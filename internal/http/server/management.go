package server

import (
	"net/http"

	appkithttpserver "github.com/containeroo/appkit/httpserver"
	"github.com/gi8lino/motus/internal/http/endpoint"
)

// newManagement exposes health, readiness, and optional metrics without the application prefix.
func newManagement(config Config) http.Handler {
	routes := appkithttpserver.ManagementRoutes{
		Health:    endpoint.Health(),
		Readiness: endpoint.Ready(config.HealthStore),
	}

	return appkithttpserver.NewManagement(routes)
}
