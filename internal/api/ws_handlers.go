package api

import (
	"net/http"
)

func (a *API) browserWS(w http.ResponseWriter, r *http.Request) {
	ticketValue := r.URL.Query().Get("ticket")
	if ticketValue == "" {
		writeError(w, http.StatusUnauthorized, "unauthorized", "missing websocket ticket")
		return
	}
	ticket, ok := a.consumeWSTicket(ticketValue)
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "invalid or expired websocket ticket")
		return
	}
	a.hub.Serve(w, r, ticket.TenantID, a.cfg.CORSOrigins, func(mapID string) (any, error) {
		return a.store.LoadMap(r.Context(), ticket.TenantID, mapID)
	})
}
