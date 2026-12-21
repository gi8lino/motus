package bootstrap

import (
	"io/fs"
	"log/slog"

	"github.com/gi8lino/motus/internal/cli"
	httpserver "github.com/gi8lino/motus/internal/http/server"
)

// NewHTTPConfig constructs the passive HTTP adapter from the completed application graph.
func NewHTTPConfig(
	assets fs.FS,
	cfg cli.Flags,
	infrastructure *Infrastructure,
	application *Application,
	logger *slog.Logger,
	version, commit string,
) httpserver.Config {
	return httpserver.Config{
		RoutePrefix:    cfg.Server.RoutePrefix,
		Assets:         assets,
		Logger:         logger,
		AccessLog:      cfg.Logging.AccessLog,
		HealthStore:    infrastructure.store,
		Version:        version,
		Commit:         commit,
		Browser:        application.browser,
		Authentication: application.authentication,
		System:         application.system,
		Users:          application.users,
		Exercises:      application.exercises,
		Workouts:       application.workouts,
		Trainings:      application.trainings,
	}
}
