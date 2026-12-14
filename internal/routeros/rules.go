package routeros

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Check is one audit item shown by the setup wizard.
type Check struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	OK      bool   `json:"ok"`
	Detail  string `json:"detail"`
	Fixable bool   `json:"fixable"`
}

// Change is a concrete write the wizard can perform.
type Change struct {
	ID          string `json:"id"`
	Description string `json:"description"`
}

// Report is the result of auditing a device for monitoring readiness.
type Report struct {
	Reachable       bool     `json:"reachable"`
	Version         string   `json:"version"`
	Checks          []Check  `json:"checks"`
	ProposedChanges []Change `json:"proposed_changes"`
	Error           string   `json:"error,omitempty"`
}

const (
	CheckService   = "service"
	CheckLogBuffer = "log_buffer"
	CheckScanRules = "scan_rules"
	CheckDetection = "detection"

	// DetectionComment tags everything MonitorLoom creates so audits and
	// re-runs are idempotent and the operator can find the rules.
	DetectionComment = "MonitorLoom: detect port scanners (PSD)"
	LogPrefix        = "PORTSCAN"
	MemoryLinesMin   = 5000
)

var scanCommentRe = regexp.MustCompile(`(?i)^SCAN:`)

func isTruthy(v any) bool {
	switch x := v.(type) {
	case bool:
		return x
	case string:
		s := strings.ToLower(strings.TrimSpace(x))
		return s == "true" || s == "yes" || s == "1"
	default:
		return false
	}
}

func isScanRule(rule map[string]any) bool {
	comment, _ := rule["comment"].(string)
	return scanCommentRe.MatchString(strings.TrimSpace(comment))
}

func ruleLogged(rule map[string]any) bool {
	if !isTruthy(rule["log"]) {
		return false
	}
	prefix, _ := rule["log-prefix"].(string)
	return strings.Contains(prefix, LogPrefix)
}

func psdRuleExists(raw []map[string]any) bool {
	for _, rule := range raw {
		if isTruthy(rule["disabled"]) {
			continue
		}
		comment, _ := rule["comment"].(string)
		if strings.TrimSpace(comment) == DetectionComment {
			return true
		}
		psd, _ := rule["psd"].(string)
		if psd != "" && psd != "none" {
			return true
		}
	}
	return false
}

func psdRuleLogged(raw []map[string]any) bool {
	for _, rule := range raw {
		if isTruthy(rule["disabled"]) {
			continue
		}
		comment, _ := rule["comment"].(string)
		psd, _ := rule["psd"].(string)
		if (strings.TrimSpace(comment) == DetectionComment || (psd != "" && psd != "none")) && ruleLogged(rule) {
			return true
		}
	}
	return false
}

// Audit performs read-only checks: is REST reachable, is the log buffer big
// enough, are the operator's scan rules logging with the expected prefix, and
// does any scan detection exist at all. Nothing is written.
func Audit(ctx context.Context, c *Client) *Report {
	report := &Report{
		Reachable:       false,
		Checks:          []Check{},
		ProposedChanges: []Change{},
	}
	resource, err := c.Resource(ctx)
	if err != nil {
		report.Error = manualOrAuthHint(err)
		return report
	}
	report.Reachable = true
	report.Version, _ = resource["version"].(string)

	// 1) REST service (informational: prefer www-ssl, then www, then api-ssl/api).
	serviceOK := true
	serviceDetail := "servicio habilitado"
	services, err := c.Get(ctx, "/ip/service")
	if err != nil {
		serviceOK = false
		serviceDetail = "no se pudo leer /ip/service"
	} else {
		byName := map[string]map[string]any{}
		for _, svc := range services {
			if name, _ := svc["name"].(string); name != "" {
				byName[name] = svc
			}
		}
		found := false
		for _, want := range []string{"www-ssl", "www", "api-ssl", "api"} {
			svc, ok := byName[want]
			if !ok || isTruthy(svc["disabled"]) {
				continue
			}
			found = true
			address, _ := svc["address"].(string)
			serviceDetail = fmt.Sprintf("%s habilitado", want)
			if address != "" {
				serviceDetail += fmt.Sprintf(" (restringido a %s)", address)
			}
			serviceOK = true
			break
		}
		if !found {
			serviceOK = false
			serviceDetail = "sin servicio www-ssl/www/api habilitado"
		}
	}
	report.Checks = append(report.Checks, Check{
		ID: CheckService, Label: "Servicio REST (www-ssl)", OK: serviceOK,
		Detail: serviceDetail, Fixable: false,
	})

	// 2) In-memory log buffer: small buffers lose lines between polls.
	bufferOK := false
	bufferDetail := "acción de log memory no encontrada"
	var memoryID string
	actions, err := c.Get(ctx, "/system/logging/action")
	if err == nil {
		for _, action := range actions {
			name, _ := action["name"].(string)
			if name != "memory" {
				continue
			}
			memoryID, _ = action[".id"].(string)
			lines, _ := action["memory-lines"].(string)
			n, _ := strconv.Atoi(lines)
			if n >= MemoryLinesMin {
				bufferOK = true
				bufferDetail = fmt.Sprintf("memory-lines=%d", n)
			} else {
				bufferDetail = fmt.Sprintf("memory-lines=%d (objetivo %d)", n, MemoryLinesMin)
			}
		}
	} else {
		bufferDetail = "no se pudo leer /system/logging/action"
	}
	report.Checks = append(report.Checks, Check{
		ID: CheckLogBuffer, Label: "Buffer de logs en memoria", OK: bufferOK,
		Detail: bufferDetail, Fixable: !bufferOK && memoryID != "",
	})

	// 3 & 4) Operator scan rules + PSD detection (filter or legacy raw).
	filters, err := c.Get(ctx, "/ip/firewall/filter")
	if err != nil {
		filters = nil
	}
	rawRules, err := c.Get(ctx, "/ip/firewall/raw")
	if err != nil {
		rawRules = nil
	}
	psdInFilter := psdRuleExists(filters)
	psdInRaw := psdRuleExists(rawRules)
	psdLogged := psdRuleLogged(filters) || psdRuleLogged(rawRules)

	scanTotal, scanLogged := 0, 0
	for _, rule := range filters {
		if !isScanRule(rule) {
			continue
		}
		scanTotal++
		if ruleLogged(rule) {
			scanLogged++
		}
	}
	scanOK := (scanTotal > 0 && scanLogged == scanTotal) || (scanTotal == 0 && psdLogged)
	scanDetail := fmt.Sprintf("%d reglas con comment ^SCAN:, %d con log %s", scanTotal, scanLogged, LogPrefix)
	if scanTotal == 0 {
		if psdLogged {
			scanDetail = fmt.Sprintf("regla PSD activa con log %s", LogPrefix)
		} else {
			scanDetail = "sin reglas con comment ^SCAN: (se creará detección PSD)"
		}
	}
	report.Checks = append(report.Checks, Check{
		ID: CheckScanRules, Label: "Reglas de detección con log", OK: scanOK,
		Detail: scanDetail, Fixable: scanTotal > 0 && scanLogged < scanTotal,
	})

	detectionOK := scanTotal > 0 || psdInFilter || psdInRaw
	detectionDetail := "detección presente"
	switch {
	case detectionOK && scanTotal > 0:
		detectionDetail = "detección por reglas ^SCAN:"
	case psdInFilter:
		detectionDetail = "detección PSD en /ip/firewall/filter"
	case psdInRaw:
		detectionDetail = "detección PSD en /ip/firewall/raw"
	default:
		detectionDetail = "sin detección de escaneos: se creará la regla PSD de MonitorLoom (solo log + address-list, sin bloqueos)"
	}
	report.Checks = append(report.Checks, Check{
		ID: CheckDetection, Label: "Detección de escaneos", OK: detectionOK,
		Detail: detectionDetail, Fixable: !detectionOK,
	})

	for _, check := range report.Checks {
		if check.OK || !check.Fixable {
			continue
		}
		report.ProposedChanges = append(report.ProposedChanges, Change{
			ID:          check.ID,
			Description: changeDescription(check.ID),
		})
	}
	return report
}

func changeDescription(id string) string {
	switch id {
	case CheckLogBuffer:
		return fmt.Sprintf("Subir memory-lines a %d en la acción de log memory", MemoryLinesMin)
	case CheckScanRules:
		return fmt.Sprintf("Activar log=yes log-prefix=%s en las reglas ^SCAN: sin logging", LogPrefix)
	case CheckDetection:
		return "Crear la regla PSD de detección (add-src-to-address-list port_scanners, log PORTSCAN)"
	default:
		return id
	}
}

func manualOrAuthHint(err error) string {
	if apiErr, ok := err.(*APIError); ok && (apiErr.Status == 401 || apiErr.Status == 403) {
		return "Autenticación rechazada: verificá usuario/clave y que el grupo tenga policy read,api,rest-api."
	}
	return ManualEnablement + " (" + err.Error() + ")"
}

// Apply re-audits the device and performs only the missing, fixable changes.
// It is idempotent: a second call on a prepared device returns no changes.
// Writes are limited to logging configuration and detection rules — never
// blocking or forwarding actions.
func Apply(ctx context.Context, c *Client) ([]Change, error) {
	report := Audit(ctx, c)
	if !report.Reachable {
		return nil, fmt.Errorf("%s", report.Error)
	}
	applied := []Change{}

	// Log buffer.
	if check := findCheck(report, CheckLogBuffer); check != nil && !check.OK && check.Fixable {
		actions, err := c.Get(ctx, "/system/logging/action")
		if err != nil {
			return applied, fmt.Errorf("read logging actions: %w", err)
		}
		for _, action := range actions {
			if name, _ := action["name"].(string); name != "memory" {
				continue
			}
			id, _ := action[".id"].(string)
			if id == "" {
				continue
			}
			if err := c.Patch(ctx, "/system/logging/action", map[string]any{
				".id": id, "memory-lines": strconv.Itoa(MemoryLinesMin),
			}); err != nil {
				return applied, fmt.Errorf("set memory-lines: %w", err)
			}
			applied = append(applied, Change{ID: CheckLogBuffer, Description: changeDescription(CheckLogBuffer)})
			break
		}
	}

	// Enable logging on existing scan rules.
	if check := findCheck(report, CheckScanRules); check != nil && !check.OK && check.Fixable {
		filters, err := c.Get(ctx, "/ip/firewall/filter")
		if err != nil {
			return applied, fmt.Errorf("read filter rules: %w", err)
		}
		for _, rule := range filters {
			if !isScanRule(rule) || ruleLogged(rule) {
				continue
			}
			id, _ := rule[".id"].(string)
			if id == "" {
				continue
			}
			if err := c.Patch(ctx, "/ip/firewall/filter", map[string]any{
				".id": id, "log": "yes", "log-prefix": LogPrefix,
			}); err != nil {
				return applied, fmt.Errorf("enable log on scan rule %s: %w", id, err)
			}
		}
		applied = append(applied, Change{ID: CheckScanRules, Description: changeDescription(CheckScanRules)})
	}

	// Create the PSD detection rule in /ip/firewall/filter (RouterOS 7 requires
	// filter — not raw — for the stateful psd matcher, and PUT to create).
	if check := findCheck(report, CheckDetection); check != nil && !check.OK {
		created, err := c.Put(ctx, "/ip/firewall/filter", map[string]any{
			"chain":                "input",
			"protocol":             "tcp",
			"psd":                  "21,3s,3,1",
			"action":               "add-src-to-address-list",
			"address-list":         "port_scanners",
			"address-list-timeout": "1h",
			"log":                  "yes",
			"log-prefix":           LogPrefix,
			"comment":              DetectionComment,
			"disabled":             "no",
		})
		if err != nil {
			return applied, fmt.Errorf("create PSD detection rule: %w", err)
		}
		_ = created
		applied = append(applied, Change{ID: CheckDetection, Description: changeDescription(CheckDetection)})
	}

	return applied, nil
}

func findCheck(report *Report, id string) *Check {
	for i := range report.Checks {
		if report.Checks[i].ID == id {
			return &report.Checks[i]
		}
	}
	return nil
}
