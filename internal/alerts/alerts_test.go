package alerts

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/monitorloom/monitorloom/internal/model"
)

func TestDispatchWebhook(t *testing.T) {
	var received map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&received); err != nil {
			t.Errorf("decode webhook payload: %v", err)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	cfg, _ := json.Marshal(map[string]string{"url": srv.URL})
	eng := NewEngine(nil, nil)
	err := eng.Dispatch(context.Background(), model.NotificationChannel{
		Name: "Slack NOC", Kind: "webhook", Config: cfg, Enabled: true,
	}, "Router Down", "Mk Router no responde")
	if err != nil {
		t.Fatalf("Dispatch webhook: %v", err)
	}
	if received["title"] != "Router Down" || received["source"] != "monitorloom" {
		t.Fatalf("unexpected webhook payload: %+v", received)
	}
}
