package realtime

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

// Message is the versioned envelope used by the browser realtime channel.
// Clients send the last sequence they processed in `subscribe` to detect gaps;
// the server always answers with a fresh snapshot, so reconnection is safe.
type Message struct {
	Type  string    `json:"type"`
	Seq   uint64    `json:"seq"`
	MapID string    `json:"map_id,omitempty"`
	TS    time.Time `json:"ts"`
	Data  any       `json:"data,omitempty"`
}

type Hub struct {
	mu      sync.RWMutex
	clients map[*Client]struct{}
	seq     atomic.Uint64
	log     *slog.Logger
}

func NewHub(log *slog.Logger) *Hub {
	return &Hub{clients: map[*Client]struct{}{}, log: log}
}

func (h *Hub) NextSeq() uint64 { return h.seq.Add(1) }

// ClientCount reports the number of active browser WebSocket connections.
func (h *Hub) ClientCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

type Client struct {
	hub      *Hub
	conn     *websocket.Conn
	send     chan []byte
	tenantID string
	mu       sync.RWMutex
	mapID    string
	closed   atomic.Bool
}

func (c *Client) setMap(mapID string) {
	c.mu.Lock()
	c.mapID = mapID
	c.mu.Unlock()
}

func (c *Client) currentMap() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.mapID
}

func (h *Hub) register(c *Client) {
	h.mu.Lock()
	h.clients[c] = struct{}{}
	h.mu.Unlock()
}

func (h *Hub) unregister(c *Client) {
	if c.closed.Swap(true) {
		return
	}
	h.mu.Lock()
	if _, ok := h.clients[c]; ok {
		delete(h.clients, c)
		close(c.send)
	}
	h.mu.Unlock()
}

func (h *Hub) Send(c *Client, msg Message) {
	raw, err := json.Marshal(msg)
	if err != nil {
		return
	}
	select {
	case c.send <- raw:
	default:
		// A slow consumer must not block the monitoring path.
		h.unregister(c)
		_ = c.conn.Close()
	}
}

// Broadcast delivers an event to every client of the tenant. A client
// subscribed to a map receives tenant-wide events (mapID == "") plus events of
// that map. A client with no map filter receives everything in the tenant.
func (h *Hub) Broadcast(tenantID, mapID, msgType string, data any) Message {
	msg := Message{Type: msgType, Seq: h.NextSeq(), MapID: mapID, TS: time.Now().UTC(), Data: data}
	raw, err := json.Marshal(msg)
	if err != nil {
		h.log.Error("realtime marshal failed", "error", err, "type", msgType)
		return msg
	}
	h.mu.RLock()
	targets := make([]*Client, 0, len(h.clients))
	for c := range h.clients {
		if c.tenantID != tenantID {
			continue
		}
		sub := c.currentMap()
		if mapID == "" || sub == "" || sub == mapID {
			targets = append(targets, c)
		}
	}
	h.mu.RUnlock()
	for _, c := range targets {
		select {
		case c.send <- raw:
		default:
			// Drop transient metric samples if a browser tab momentarily lags
			// instead of killing the WebSocket connection every poll cycle.
			if msgType == "metric.sample" {
				continue
			}
			h.unregister(c)
			_ = c.conn.Close()
		}
	}
	return msg
}

type SnapshotFunc func(mapID string) (any, error)

// Serve upgrades a browser connection. The caller must authenticate the request
// and pass the tenant from the signed token, never from a query parameter.
func (h *Hub) Serve(w http.ResponseWriter, r *http.Request, tenantID string, allowedOrigins []string, snapshot SnapshotFunc) {
	upgrader := websocket.Upgrader{
		ReadBufferSize:  4096,
		WriteBufferSize: 16384,
		CheckOrigin: func(r *http.Request) bool {
			origin := r.Header.Get("Origin")
			if origin == "" {
				return true
			}
			for _, allowed := range allowedOrigins {
				if strings.EqualFold(strings.TrimRight(allowed, "/"), strings.TrimRight(origin, "/")) {
					return true
				}
			}
			host := r.Host
			return strings.Contains(origin, "://"+host)
		},
	}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	c := &Client{hub: h, conn: conn, send: make(chan []byte, 512), tenantID: tenantID}
	h.register(c)
	defer func() {
		h.unregister(c)
		_ = conn.Close()
	}()

	go c.writeLoop()
	h.Send(c, Message{Type: "hello", Seq: h.NextSeq(), TS: time.Now().UTC(), Data: map[string]any{
		"protocol": 1,
		"message":  "send subscribe with map_id",
	}})

	conn.SetReadLimit(8192)
	_ = conn.SetReadDeadline(time.Now().Add(70 * time.Second))
	conn.SetPongHandler(func(string) error {
		return conn.SetReadDeadline(time.Now().Add(70 * time.Second))
	})
	for {
		var inbound struct {
			Type  string `json:"type"`
			MapID string `json:"map_id"`
			Seq   uint64 `json:"seq"`
		}
		if err := conn.ReadJSON(&inbound); err != nil {
			return
		}
		switch inbound.Type {
		case "subscribe":
			if inbound.MapID == "" {
				c.setMap("")
				h.Send(c, Message{Type: "subscribed", Seq: h.NextSeq(), TS: time.Now().UTC(), Data: map[string]any{"map_id": ""}})
				continue
			}
			payload, err := snapshot(inbound.MapID)
			if err != nil {
				h.Send(c, Message{Type: "error", Seq: h.NextSeq(), TS: time.Now().UTC(), Data: map[string]any{"code": "map_not_found"}})
				continue
			}
			c.setMap(inbound.MapID)
			h.Send(c, Message{Type: "map.snapshot", Seq: h.NextSeq(), MapID: inbound.MapID, TS: time.Now().UTC(), Data: payload})
		case "unsubscribe":
			c.setMap("")
		case "ping":
			h.Send(c, Message{Type: "pong", Seq: h.NextSeq(), TS: time.Now().UTC()})
		}
	}
}

func (c *Client) writeLoop() {
	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case raw, ok := <-c.send:
			if !ok {
				_ = c.conn.WriteMessage(websocket.CloseMessage, nil)
				return
			}
			_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := c.conn.WriteMessage(websocket.TextMessage, raw); err != nil {
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}
