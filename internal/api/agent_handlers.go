package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/monitorloom/monitorloom/internal/protocol"
	"github.com/monitorloom/monitorloom/internal/store"
)

type enrollAgentRequest struct {
	Token   string `json:"token"`
	Name    string `json:"name"`
	Version string `json:"version"`
}

func (a *API) enrollAgent(w http.ResponseWriter, r *http.Request) {
	if !a.loginLimiter.Allow("enroll:" + clientIP(r)) {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "too many enrollment attempts")
		return
	}
	var req enrollAgentRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "validation_error", "invalid JSON body")
		return
	}
	if strings.TrimSpace(req.Token) == "" {
		writeError(w, http.StatusBadRequest, "validation_error", "token is required")
		return
	}
	result, err := a.store.EnrollAgent(r.Context(), req.Token, strings.TrimSpace(req.Name), req.Version)
	if err == store.ErrNotFound && a.cfg.AgentEnrollToken != "" &&
		subtle.ConstantTimeCompare([]byte(req.Token), []byte(a.cfg.AgentEnrollToken)) == 1 {
		result, err = a.store.ReenrollBootstrapAgent(r.Context(), strings.TrimSpace(req.Name), req.Version)
	}
	if err != nil {
		if err == store.ErrNotFound {
			writeError(w, http.StatusUnauthorized, "invalid_token", "invalid enrollment token")
			return
		}
		a.handleStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"agent_id": result.AgentID,
		"secret":   result.Secret,
		"name":     result.Name,
		"ws_url":   websocketURL(r, "/api/v1/agent/ws"),
	})
}

func websocketURL(r *http.Request, path string) string {
	scheme := "ws"
	if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		scheme = "wss"
	}
	host := r.Host
	if forwarded := r.Header.Get("X-Forwarded-Host"); forwarded != "" {
		host = forwarded
	}
	return scheme + "://" + host + path
}

func bearer(r *http.Request) string {
	header := r.Header.Get("Authorization")
	parts := strings.SplitN(header, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return ""
	}
	return strings.TrimSpace(parts[1])
}

func (a *API) agentWS(w http.ResponseWriter, r *http.Request) {
	secret := bearer(r)
	if secret == "" {
		writeError(w, http.StatusUnauthorized, "unauthorized", "missing agent secret")
		return
	}
	identity, err := a.store.AgentBySecret(r.Context(), secret)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "invalid agent secret")
		return
	}
	upgrader := websocket.Upgrader{ReadBufferSize: 8192, WriteBufferSize: 8192, CheckOrigin: func(*http.Request) bool { return true }}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer func() { _ = conn.Close() }()

	_ = conn.SetReadDeadline(time.Now().Add(15 * time.Second))
	var hello protocol.Hello
	if err := conn.ReadJSON(&hello); err != nil || hello.Type != "hello" {
		_ = conn.WriteJSON(protocol.Error{Type: "error", Code: "hello_required", Message: "send hello first"})
		return
	}
	if hello.Protocol != protocol.Version {
		_ = conn.WriteJSON(protocol.Error{Type: "error", Code: "protocol_mismatch", Message: "unsupported protocol version"})
		return
	}
	assignments, err := a.store.Assignments(r.Context(), identity.TenantID, identity.SiteID)
	if err != nil {
		_ = conn.WriteJSON(protocol.Error{Type: "error", Code: "internal", Message: "cannot load assignments"})
		return
	}
	allowed := map[string]bool{}
	ackAssignments := make([]protocol.Assignment, 0, len(assignments))
	for _, assignment := range assignments {
		allowed[assignment.DeviceID] = true
		item := protocol.Assignment{
			DeviceID:      assignment.DeviceID,
			DeviceName:    assignment.DeviceName,
			PrimaryIP:     assignment.PrimaryIP,
			SNMPCommunity: assignment.SNMPCommunity,
		}
		for _, it := range assignment.Interfaces {
			item.Interfaces = append(item.Interfaces, protocol.AssignmentInterface{
				ID: it.ID, Name: it.Name, IfIndex: it.IfIndex, SpeedBps: it.SpeedBps,
			})
		}
		ackAssignments = append(ackAssignments, item)
	}
	if err := conn.WriteJSON(protocol.HelloAck{
		Type: "hello.ack", Protocol: protocol.Version, HeartbeatSeconds: 15, Assignments: ackAssignments,
	}); err != nil {
		return
	}
	_ = a.store.SetAgentPresence(r.Context(), identity.ID, "online", hello.Version)
	a.hub.Broadcast(identity.TenantID, "", "agent.status", map[string]any{
		"agent_id": identity.ID, "status": "online", "last_seen_at": time.Now().UTC(),
	})
	a.log.Info("agent connected", "agent_id", identity.ID, "tenant_id", identity.TenantID, "devices", len(assignments))
	defer func() {
		_ = a.store.SetAgentPresence(context.Background(), identity.ID, "offline", "")
		a.hub.Broadcast(identity.TenantID, "", "agent.status", map[string]any{
			"agent_id": identity.ID, "status": "offline", "last_seen_at": time.Now().UTC(),
		})
		a.log.Info("agent disconnected", "agent_id", identity.ID)
	}()

	for {
		_ = conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return
		}
		var envelope struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(raw, &envelope); err != nil {
			continue
		}
		switch envelope.Type {
		case "heartbeat":
			_ = a.store.SetAgentPresence(r.Context(), identity.ID, "online", "")
			_ = conn.WriteJSON(map[string]any{"type": "heartbeat.ack", "ts": time.Now().UTC()})
		case "samples":
			var batch protocol.SampleBatch
			if err := json.Unmarshal(raw, &batch); err != nil || batch.MsgID == "" {
				_ = conn.WriteJSON(protocol.Error{Type: "error", Code: "invalid_batch", Message: "msg_id and samples are required"})
				continue
			}
			valid := true
			for _, sample := range batch.Samples {
				if !allowed[sample.DeviceID] {
					valid = false
					break
				}
			}
			if !valid {
				_ = conn.WriteJSON(protocol.Error{Type: "error", Code: "device_not_assigned", Message: "device is not assigned to this agent"})
				continue
			}
			claimed, err := a.store.ClaimAgentBatch(r.Context(), identity.TenantID, identity.ID, batch.MsgID)
			if err != nil {
				_ = conn.WriteJSON(protocol.Error{Type: "error", Code: "internal", Message: "cannot claim batch"})
				continue
			}
			if !claimed {
				_ = conn.WriteJSON(protocol.Ack{Type: "ack", MsgID: batch.MsgID})
				continue
			}
			source := "agent:" + identity.ID
			if batch.Simulated {
				source = "agent-simulated:" + identity.ID
			}
			accepted, err := a.monitor.RecordBatch(r.Context(), identity.TenantID, source, batch.Samples)
			if err != nil {
				a.store.ReleaseAgentBatch(r.Context(), identity.ID, batch.MsgID)
				a.log.Warn("agent sample batch failed", "agent_id", identity.ID, "error", err)
				_ = conn.WriteJSON(protocol.Error{Type: "error", Code: "ingest_failed", Message: "sample batch rejected"})
				continue
			}
			_ = a.store.CompleteAgentBatch(r.Context(), identity.ID, batch.MsgID, accepted)
			_ = a.store.SetAgentPresence(r.Context(), identity.ID, "online", "")
			_ = conn.WriteJSON(protocol.Ack{Type: "ack", MsgID: batch.MsgID})
		case "ping":
			_ = conn.WriteJSON(map[string]any{"type": "pong", "ts": time.Now().UTC()})
		}
	}
}
