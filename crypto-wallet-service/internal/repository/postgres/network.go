package postgres

import (
	"context"
	"database/sql"
	"fmt"
)

// LoadActiveNetwork reads the platform's active TRON network from
// platform_settings.current_network — the single source of truth set by the admin on
// /admin/network (shared with the webapp + backend). Returns "nile" or "mainnet".
//
// The wallet service binds its TRON client at startup, so it reads this once and a
// network switch takes effect on the service's next restart (the network-switcher's
// agreed restart-based design). An empty result (flag unset) means "keep the
// config.yaml default" and is not an error.
func LoadActiveNetwork(ctx context.Context, db *sql.DB) (string, error) {
	var network string
	// `value` is a jsonb scalar string ("nile"/"mainnet"); #>> '{}' extracts it as text.
	err := db.QueryRowContext(ctx,
		`SELECT value #>> '{}' FROM public.platform_settings WHERE key = 'current_network'`,
	).Scan(&network)
	if err == sql.ErrNoRows {
		return "", nil // flag not set → caller keeps the config.yaml network
	}
	if err != nil {
		return "", fmt.Errorf("read current_network: %w", err)
	}
	if network == "mainnet" {
		return "mainnet", nil
	}
	return "nile", nil
}
