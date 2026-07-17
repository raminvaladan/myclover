package postgres

import (
	"context"
	"database/sql"
	"fmt"

	"go.uber.org/zap"
)

// DepositCursorRepository persists the deposit scanner's per-address watermark.
//
// Finding #25: the watermark used to live in a Go struct field, seeded on every boot to `now - 1h`.
// It therefore died with the process, and any outage longer than an hour silently dropped every
// deposit in the window — the monitor came back and never looked that far back. A watermark is a
// claim about what has already been accounted for; that claim has to outlive the thing making it.
type DepositCursorRepository struct {
	db     *sql.DB
	logger *zap.Logger
}

func NewDepositCursorRepository(db *sql.DB, logger *zap.Logger) *DepositCursorRepository {
	return &DepositCursorRepository{db: db, logger: logger}
}

// LoadCursors returns the watermark (block time, ms) for every address scanned on this network,
// keyed by address. Addresses with no cursor yet are simply absent — the caller decides what an
// unseeded address means, because "we have never scanned this" and "we scanned it and found
// nothing" are different facts and must not collapse into a zero here.
func (r *DepositCursorRepository) LoadCursors(ctx context.Context, network string) (map[string]int64, error) {
	const q = `SELECT address, last_block_time FROM deposit_scan_cursors WHERE network=$1`
	rows, err := r.db.QueryContext(ctx, q, network)
	if err != nil {
		return nil, fmt.Errorf("load deposit cursors: %w", err)
	}
	defer rows.Close()

	cursors := make(map[string]int64)
	for rows.Next() {
		var addr string
		var lastBlockTime int64
		if err := rows.Scan(&addr, &lastBlockTime); err != nil {
			return nil, fmt.Errorf("scan deposit cursor: %w", err)
		}
		cursors[addr] = lastBlockTime
	}
	return cursors, rows.Err()
}

// SaveCursor advances one address's watermark.
//
// The `where` clause makes this monotonic in the database rather than only in the caller: a cursor
// can move forward, never back. Two instances of this service, or a retry racing a slower pass,
// cannot rewind a watermark and re-credit a window — and more importantly, a rewind would make the
// scanner's central claim ("everything at or below this block time is accounted for") false, with
// nothing to catch it. Monotonicity is cheap to assert here and impossible to reconstruct later.
func (r *DepositCursorRepository) SaveCursor(ctx context.Context, address, network string, lastBlockTime int64) error {
	const q = `
		INSERT INTO deposit_scan_cursors (address, network, last_block_time, updated_at)
		VALUES ($1, $2, $3, now())
		ON CONFLICT (address, network) DO UPDATE
		   SET last_block_time = excluded.last_block_time,
		       updated_at      = now()
		 WHERE deposit_scan_cursors.last_block_time < excluded.last_block_time
	`
	if _, err := r.db.ExecContext(ctx, q, address, network, lastBlockTime); err != nil {
		return fmt.Errorf("save deposit cursor: %w", err)
	}
	return nil
}
