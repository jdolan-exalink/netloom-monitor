// Command dude-import loads a MikroTik The Dude database (dude.db) into
// MonitorLoom: devices, one map with the Dude positions and the links between
// them. It prints a summary and never prints credentials or the connection
// string; run with --dry-run to see what an import would do.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/google/uuid"
	"github.com/monitorloom/monitorloom/internal/db"
	"github.com/monitorloom/monitorloom/internal/dudeimport"
	"github.com/monitorloom/monitorloom/internal/store"
)

func main() {
	dbPath := flag.String("db", "fixtures/dude.db", "path to the dude.db file to import")
	tenant := flag.String("tenant", "", "target tenant UUID (required)")
	site := flag.String("site", "", "target site UUID (optional; uses or creates the \"Importado Dude\" site)")
	mapName := flag.String("map-name", dudeimport.DefaultMapName, "name of the map to create or reuse")
	dryRun := flag.Bool("dry-run", false, "print the import summary without writing anything")
	databaseURL := flag.String("database-url", os.Getenv("DATABASE_URL"), "PostgreSQL connection URL (defaults to DATABASE_URL)")
	flag.Parse()

	if err := run(*dbPath, *tenant, *site, *mapName, *dryRun, *databaseURL); err != nil {
		fmt.Fprintln(os.Stderr, "dude-import: "+redact(err.Error(), *databaseURL))
		os.Exit(1)
	}
}

func run(dbPath, tenantID, siteID, mapName string, dryRun bool, databaseURL string) error {
	if strings.TrimSpace(dbPath) == "" {
		return errors.New("--db is required")
	}
	if err := parseUUID("tenant", tenantID); err != nil {
		return err
	}
	if siteID != "" {
		if err := parseUUID("site", siteID); err != nil {
			return err
		}
	}
	if strings.TrimSpace(databaseURL) == "" {
		return errors.New("no database URL: pass --database-url or set DATABASE_URL")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Open(ctx, databaseURL)
	if err != nil {
		return fmt.Errorf("database connection failed: %w", err)
	}
	defer pool.Close()

	res, err := dudeimport.Import(ctx, store.New(pool), dudeimport.Options{
		DBPath:   dbPath,
		TenantID: tenantID,
		SiteID:   siteID,
		MapName:  mapName,
		DryRun:   dryRun,
	})
	if err != nil {
		return err
	}
	printSummary(dbPath, tenantID, siteID, mapName, res)
	return nil
}

func parseUUID(flag, value string) error {
	if _, err := uuid.Parse(value); err != nil {
		return fmt.Errorf("--%s must be a UUID", flag)
	}
	return nil
}

func printSummary(dbPath, tenantID, siteID, mapName string, res *dudeimport.Result) {
	format := "relational tables"
	if res.Format == dudeimport.FormatNova {
		format = "Dude objects (objs)"
	}
	fmt.Printf("source: %s — %s, %d devices, %d links, %d maps\n",
		dbPath, format, res.SourceDevices, res.SourceLinks, res.SourceMaps)
	fmt.Printf("tenant: %s\n", tenantID)
	fmt.Printf("site: %s (%s)\n", siteLabel(siteID, res), createdLabel(res.SiteCreated, res.DryRun))
	mapLabel := fmt.Sprintf("%s (%s)", mapName, res.MapID)
	if res.MapID == "" {
		mapLabel = mapName
	}
	fmt.Printf("map: %s (%s)\n", mapLabel, createdLabel(res.MapCreated, res.DryRun))
	fmt.Printf("devices: %d created, %d reused\n", res.DevicesCreated, res.DevicesReused)
	fmt.Printf("map elements: %d created, %d reused", res.ElementsCreated, res.ElementsReused)
	if res.ElementsSkipped > 0 {
		fmt.Printf(", %d skipped", res.ElementsSkipped)
	}
	fmt.Println()
	fmt.Printf("interfaces: %d created, %d reused\n", res.InterfacesCreated, res.InterfacesReused)
	fmt.Printf("links: %d created, %d reused", res.LinksCreated, res.LinksReused)
	if res.LinksSkipped > 0 {
		fmt.Printf(", %d skipped", res.LinksSkipped)
	}
	if res.InterfacesBound > 0 {
		fmt.Printf(", %d bound to interfaces", res.InterfacesBound)
	}
	fmt.Println()
	for _, w := range res.Warnings {
		fmt.Printf("warning: %s\n", w)
	}
	if res.DryRun {
		fmt.Println("dry run: no changes were written")
	}
}

func siteLabel(siteID string, res *dudeimport.Result) string {
	if siteID != "" {
		return siteID
	}
	if res.SiteID == "" {
		return dudeimport.DefaultSiteName
	}
	return fmt.Sprintf("%s (%s)", dudeimport.DefaultSiteName, res.SiteID)
}

func createdLabel(created, dryRun bool) string {
	switch {
	case created && dryRun:
		return "would be created"
	case created:
		return "created"
	default:
		return "existing"
	}
}

// redact removes the connection string (and its password, if any) from an
// error message so no secret can reach the terminal or a log.
func redact(msg, databaseURL string) string {
	if databaseURL == "" {
		return msg
	}
	msg = strings.ReplaceAll(msg, databaseURL, "[redacted]")
	if u, err := url.Parse(databaseURL); err == nil && u.User != nil {
		if pw, ok := u.User.Password(); ok && pw != "" {
			msg = strings.ReplaceAll(msg, pw, "[redacted]")
		}
	}
	return msg
}
