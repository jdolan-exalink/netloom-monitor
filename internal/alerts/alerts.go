// Package alerts evaluates alert rules against operational events and
// dispatches notifications over Telegram, SMTP email, and HTTP Webhooks
// (Slack/Discord/generic JSON) with per-(rule, device) cooldown deduplication.
package alerts

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/smtp"
	"strings"
	"sync"
	"time"

	"github.com/monitorloom/monitorloom/internal/model"
	"github.com/monitorloom/monitorloom/internal/store"
)

type Engine struct {
	store  *store.Store
	log    *slog.Logger
	client *http.Client

	mu       sync.Mutex
	cooldown map[string]time.Time
	streaks  map[string]int
	active   map[string]bool
}

func NewEngine(st *store.Store, log *slog.Logger) *Engine {
	return &Engine{
		store:    st,
		log:      log,
		client:   &http.Client{Timeout: 8 * time.Second},
		cooldown: map[string]time.Time{},
		streaks:  map[string]int{},
		active:   map[string]bool{},
	}
}

// EvaluateHysteresis requires minConsecutive consecutive failures for a key
// before dispatching an alert, preventing flapping on brief micro-spikes.
func (e *Engine) EvaluateHysteresis(ctx context.Context, tenantID, key, deviceID, deviceName, eventKind, severity, message string, minConsecutive int) {
	if minConsecutive < 1 {
		minConsecutive = 1
	}
	e.mu.Lock()
	e.streaks[key]++
	count := e.streaks[key]
	if count >= minConsecutive {
		e.active[key] = true
	}
	e.mu.Unlock()
	if count < minConsecutive {
		return
	}
	e.Evaluate(ctx, tenantID, deviceID, deviceName, eventKind, severity, message)
}

// Resolve clears any active hysteresis state for key and, if an alert had
// previously fired for it, dispatches a recovery notification.
func (e *Engine) Resolve(ctx context.Context, tenantID, key, deviceID, deviceName, eventKind, message string) {
	e.mu.Lock()
	wasActive := e.active[key]
	delete(e.streaks, key)
	delete(e.active, key)
	e.mu.Unlock()
	if !wasActive {
		return
	}
	e.Evaluate(ctx, tenantID, deviceID, deviceName, eventKind, "resolved", "[RECUPERADO] "+message)
}

// Evaluate checks enabled alert rules for the tenant and dispatches matching channels.
func (e *Engine) Evaluate(ctx context.Context, tenantID, deviceID, deviceName, eventKind, severity, message string) {
	now := time.Now().UTC()
	if severity != "resolved" {
		if silenced, winName := e.store.IsUnderMaintenance(ctx, tenantID, deviceID, now); silenced {
			if e.log != nil {
				e.log.Info("alert suppressed by maintenance window", "window", winName, "device", deviceName, "event", eventKind)
			}
			return
		}
	}
	rules, err := e.store.AlertRules(ctx, tenantID)
	if err != nil || len(rules) == 0 {
		return
	}
	channels, err := e.store.NotificationChannels(ctx, tenantID)
	if err != nil {
		return
	}
	chanByID := map[string]model.NotificationChannel{}
	for _, c := range channels {
		if c.Enabled {
			chanByID[c.ID] = c
		}
	}
	for _, rule := range rules {
		if !rule.Enabled {
			continue
		}
		var cond struct {
			Event string `json:"event"`
		}
		_ = json.Unmarshal(rule.Condition, &cond)
		if cond.Event != "" && cond.Event != "any" && cond.Event != eventKind {
			continue
		}
		cdKey := rule.ID + "|" + deviceID + "|" + severity
		e.mu.Lock()
		last, seen := e.cooldown[cdKey]
		cd := time.Duration(rule.CooldownSeconds) * time.Second
		if cd <= 0 {
			cd = 5 * time.Minute
		}
		if severity != "resolved" && seen && now.Sub(last) < cd {
			e.mu.Unlock()
			continue
		}
		e.cooldown[cdKey] = now
		e.mu.Unlock()

		title := fmt.Sprintf("[MonitorLoom · %s] %s", strings.ToUpper(severity), rule.Name)
		body := fmt.Sprintf("%s\nEquipo: %s\nEvento: %s\nFecha: %s", message, deviceName, eventKind, now.Format(time.RFC3339))
		for _, cid := range rule.ChannelIDs {
			ch, ok := chanByID[cid]
			if !ok {
				continue
			}
			sendErr := e.Dispatch(ctx, ch, title, body)
			status := "sent"
			var sentAt *time.Time
			payload := map[string]any{
				"rule":    rule.Name,
				"channel": ch.Name,
				"device":  deviceName,
				"message": message,
			}
			if sendErr != nil {
				status = "failed"
				payload["error"] = sendErr.Error()
			} else {
				t := time.Now().UTC()
				sentAt = &t
			}
			_, _ = e.store.EnqueueNotification(ctx, tenantID, ch.Kind+":"+ch.Name, status, payload, sentAt)
		}
	}
}

// TestChannel sends a test alert message through a configured channel.
func (e *Engine) TestChannel(ctx context.Context, ch model.NotificationChannel) error {
	return e.Dispatch(ctx, ch,
		"[MonitorLoom] Mensaje de prueba",
		fmt.Sprintf("El canal %q (%s) está correctamente configurado y operativo.", ch.Name, ch.Kind),
	)
}

// Dispatch delivers a single alert message to Telegram, Webhook, or SMTP.
func (e *Engine) Dispatch(ctx context.Context, ch model.NotificationChannel, title, body string) error {
	var cfg map[string]any
	if err := json.Unmarshal(ch.Config, &cfg); err != nil {
		return fmt.Errorf("invalid channel config: %w", err)
	}
	str := func(k string) string {
		v, _ := cfg[k].(string)
		return strings.TrimSpace(v)
	}
	switch ch.Kind {
	case "telegram":
		token := str("bot_token")
		chatID := str("chat_id")
		if token == "" || chatID == "" {
			return fmt.Errorf("telegram channel requires bot_token and chat_id")
		}
		url := fmt.Sprintf("https://api.telegram.org/bot%s/sendMessage", token)
		raw, _ := json.Marshal(map[string]any{
			"chat_id": chatID,
			"text":    title + "\n\n" + body,
		})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(raw))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := e.client.Do(req)
		if err != nil {
			return err
		}
		defer func() { _ = resp.Body.Close() }()
		if resp.StatusCode >= 300 {
			return fmt.Errorf("telegram returned HTTP %d", resp.StatusCode)
		}
		return nil

	case "webhook":
		url := str("url")
		if url == "" {
			return fmt.Errorf("webhook channel requires url")
		}
		// Payload compatible with Slack, Discord (content), and generic webhooks.
		raw, _ := json.Marshal(map[string]any{
			"title":   title,
			"message": body,
			"text":    title + "\n" + body,
			"content": title + "\n" + body,
			"source":  "monitorloom",
			"ts":      time.Now().UTC().Format(time.RFC3339),
		})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(raw))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		if authHdr := str("authorization"); authHdr != "" {
			req.Header.Set("Authorization", authHdr)
		}
		resp, err := e.client.Do(req)
		if err != nil {
			return err
		}
		defer func() { _ = resp.Body.Close() }()
		if resp.StatusCode >= 300 {
			return fmt.Errorf("webhook returned HTTP %d", resp.StatusCode)
		}
		return nil

	case "smtp":
		host := str("host")
		port := str("port")
		if port == "" {
			port = "587"
		}
		from := str("from")
		to := str("to")
		user := str("username")
		pass := str("password")
		if host == "" || from == "" || to == "" {
			return fmt.Errorf("smtp channel requires host, from and to")
		}
		var auth smtp.Auth
		if user != "" {
			auth = smtp.PlainAuth("", user, pass, host)
		}
		msg := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n%s\r\n",
			from, to, title, body)
		recipients := []string{}
		for _, r := range strings.Split(to, ",") {
			if r = strings.TrimSpace(r); r != "" {
				recipients = append(recipients, r)
			}
		}
		return smtp.SendMail(host+":"+port, auth, from, recipients, []byte(msg))

	default:
		return fmt.Errorf("unsupported channel kind %q", ch.Kind)
	}
}
