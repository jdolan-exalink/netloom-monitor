package store

import (
	"context"
	"log/slog"
	"time"
)

// PurgeOldMetricSamples deletes metric_samples older than retentionDays in
// bounded chunks so PostgreSQL never takes long table locks.
func (s *Store) PurgeOldMetricSamples(ctx context.Context, retentionDays int) (int64, error) {
	if retentionDays < 1 {
		retentionDays = 30
	}
	cutoff := time.Now().UTC().AddDate(0, 0, -retentionDays)
	var total int64
	for i := 0; i < 50; i++ {
		if ctx.Err() != nil {
			return total, ctx.Err()
		}
		tag, err := s.Pool.Exec(ctx, `
			delete from metric_samples
			where id in (
				select id from metric_samples
				where recorded_at < $1
				limit 10000
			)`, cutoff)
		if err != nil {
			return total, err
		}
		n := tag.RowsAffected()
		total += n
		if n < 10000 {
			break
		}
	}
	return total, nil
}

// StartMetricRetention runs a periodic background job purging expired metric
// samples so long-running deployments keep fast 24h / 30d queries.
func (s *Store) StartMetricRetention(ctx context.Context, retentionDays int, log *slog.Logger) {
	if retentionDays < 1 {
		retentionDays = 30
	}
	run := func() {
		pctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		purged, err := s.PurgeOldMetricSamples(pctx, retentionDays)
		if err != nil {
			log.Warn("metric retention purge failed", "error", err)
			return
		}
		if purged > 0 {
			log.Info("metric retention purge complete", "purged", purged, "retention_days", retentionDays)
		}
	}

	// Delay first pass slightly so startup finishes cleanly.
	select {
	case <-ctx.Done():
		return
	case <-time.After(45 * time.Second):
		run()
	}

	ticker := time.NewTicker(6 * time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}
