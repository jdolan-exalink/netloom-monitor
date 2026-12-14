package vpn

import (
	"strconv"
	"strings"
	"time"
)

// RouterOS and OPNsense both answer with loosely typed JSON maps: values
// arrive as strings, numbers or booleans depending on the endpoint. These
// readers normalise them without failing the whole snapshot.

// fieldString reads the first non-empty string among keys.
func fieldString(row map[string]any, keys ...string) string {
	for _, key := range keys {
		raw, ok := row[key]
		if !ok || raw == nil {
			continue
		}
		switch value := raw.(type) {
		case string:
			if strings.TrimSpace(value) != "" {
				return strings.TrimSpace(value)
			}
		case float64:
			return strconv.FormatFloat(value, 'f', -1, 64)
		case bool:
			return strconv.FormatBool(value)
		}
	}
	return ""
}

// fieldRaw returns the untouched value so callers can inspect mixed string
// and numeric shapes.
func fieldRaw(row map[string]any, keys ...string) any {
	for _, key := range keys {
		if raw, ok := row[key]; ok && raw != nil {
			return raw
		}
	}
	return nil
}

// fieldBool reads a "true"/"false"/"yes"/"no"/1/0 style flag.
func fieldBool(row map[string]any, keys ...string) bool {
	for _, key := range keys {
		raw, ok := row[key]
		if !ok || raw == nil {
			continue
		}
		switch value := raw.(type) {
		case bool:
			return value
		case string:
			switch strings.ToLower(strings.TrimSpace(value)) {
			case "true", "yes", "on", "1":
				return true
			case "false", "no", "off", "0", "":
				return false
			}
		case float64:
			return value != 0
		}
	}
	return false
}

// fieldInt64 reads a byte counter that may arrive as "1234" or 1234.
func fieldInt64(row map[string]any, keys ...string) int64 {
	for _, key := range keys {
		raw, ok := row[key]
		if !ok || raw == nil {
			continue
		}
		switch value := raw.(type) {
		case string:
			parsed, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
			if err == nil {
				return parsed
			}
		case float64:
			return int64(value)
		case int64:
			return value
		}
	}
	return 0
}

// firstNonEmpty returns the first trimmed non-empty value.
func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

// firstHost returns the first address of a comma separated list, dropping
// any CIDR suffix so "10.0.0.5/32" and "10.0.0.5" compare equal.
func firstHost(list string) string {
	item := strings.TrimSpace(strings.Split(list, ",")[0])
	if item == "" {
		return ""
	}
	if idx := strings.IndexByte(item, '/'); idx > 0 {
		return item[:idx]
	}
	return item
}

// parseEpoch converts an epoch-seconds value (WireGuard/OPNsense style,
// arriving as string or number) to a UTC time. Zero when never handshaked.
func parseEpoch(raw any) time.Time {
	var seconds int64
	switch value := raw.(type) {
	case string:
		parsed, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
		if err != nil {
			return time.Time{}
		}
		seconds = parsed
	case float64:
		seconds = int64(value)
	case int64:
		seconds = value
	default:
		return time.Time{}
	}
	if seconds <= 0 {
		return time.Time{}
	}
	return time.Unix(seconds, 0).UTC()
}

// parseRouterOSDuration parses RouterOS 7 relative durations such as "42s",
// "1m23s", "2h15m3s", "1d4h12m5s", "2w3d1h" or "3m5s123ms". Returns false on
// empty strings, "never", or unrecognised formats.
func parseRouterOSDuration(raw string) (time.Duration, bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || s == "never" {
		return 0, false
	}
	var total time.Duration
	var matched bool
	i := 0
	for i < len(s) {
		start := i
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
		}
		if i == start || i >= len(s) {
			return 0, false
		}
		n, err := strconv.ParseInt(s[start:i], 10, 64)
		if err != nil {
			return 0, false
		}
		unitStart := i
		for i < len(s) && s[i] >= 'a' && s[i] <= 'z' {
			i++
		}
		switch s[unitStart:i] {
		case "w":
			total += time.Duration(n) * 7 * 24 * time.Hour
		case "d":
			total += time.Duration(n) * 24 * time.Hour
		case "h":
			total += time.Duration(n) * time.Hour
		case "m":
			total += time.Duration(n) * time.Minute
		case "s":
			total += time.Duration(n) * time.Second
		case "ms":
			total += time.Duration(n) * time.Millisecond
		default:
			return 0, false
		}
		matched = true
	}
	if !matched || total <= 0 {
		return 0, false
	}
	return total, true
}
