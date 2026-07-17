package postgres

// What a NULL column is allowed to do to a read.
//
// `transactions.tx_hash` and `transactions.block_number` are both NULLable, `domain.Transaction` holds
// both as plain Go scalars, and lib/pq does not quietly turn NULL into a zero — it fails the whole
// Scan, which fails the whole statement. So ONE NULL-bearing row makes a query return NOTHING rather
// than one bad row, and `ListPending` selecting `status='pending'` is what the deposit/withdrawal
// workers run on a timer.
//
// This test exists because the rest of the suite CANNOT catch that. Every other fake here hands back
// Go values, and a Go value is never NULL — so the fakes agree with each other while disagreeing with
// Postgres, and stay green through exactly the bug they are meant to stop. Phase 3 proved that twice
// over: it fixed tx_hash and left block_number, the adjacent column of the same SELECT, to fail with
// `converting NULL to int64 is unsupported` on every worker tick, forever, the first time a withdrawal
// was held. Nothing in the suite noticed.
//
// So the fake below is deliberately the ONE thing the real database is and the other fakes are not:
// a source of NULLs. If a column is added to those SELECT lists, add it here as NULL first and watch
// this fail — that is the point.

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"io"
	"testing"
	"time"

	"go.uber.org/zap"
)

// The column list of the three transaction reads, in order.
var txColumns = []string{
	"id", "user_id", "wallet_id", "type", "status", "amount", "fee",
	"from_address", "to_address", "tx_hash", "block_number",
	"confirmations", "note", "created_at", "updated_at",
}

// nullRow is one `transactions` row shaped exactly like the one claim_withdrawal writes for a
// withdrawal that has won its reservation but has not been signed yet: NULL tx_hash, and NULL
// block_number because the insert does not mention the column and it has no default.
func nullRow() []driver.Value {
	now := time.Now().UTC()
	return []driver.Value{
		"11111111-1111-1111-1111-111111111111", // id
		"22222222-2222-2222-2222-222222222222", // user_id
		"33333333-3333-3333-3333-333333333333", // wallet_id
		"withdrawal", "pending",
		int64(10_000_000), int64(0),
		"TFrom", "TTo",
		nil,          // tx_hash      — NULL: nothing signed yet
		nil,          // block_number — NULL: not mined, and the insert omits the column
		int64(0),     // confirmations
		"probe note", // note
		now, now,
	}
}

type nullDriver struct{}

func (nullDriver) Open(string) (driver.Conn, error) { return nullConn{}, nil }

type nullConn struct{}

func (nullConn) Prepare(string) (driver.Stmt, error) { return nullStmt{}, nil }
func (nullConn) Close() error                        { return nil }
func (nullConn) Begin() (driver.Tx, error)           { return nil, io.EOF }

type nullStmt struct{}

func (nullStmt) Close() error                                    { return nil }
func (nullStmt) NumInput() int                                   { return -1 }
func (nullStmt) Exec([]driver.Value) (driver.Result, error)      { return nil, io.EOF }
func (nullStmt) Query([]driver.Value) (driver.Rows, error)       { return &nullRows{}, nil }

type nullRows struct{ done bool }

func (r *nullRows) Columns() []string { return txColumns }
func (r *nullRows) Close() error      { return nil }
func (r *nullRows) Next(dest []driver.Value) error {
	if r.done {
		return io.EOF
	}
	r.done = true
	copy(dest, nullRow())
	return nil
}

func init() { sql.Register("nullrows", nullDriver{}) }

// ListPending is the one the workers run on a timer, so a NULL here is a platform-wide outage rather
// than one odd row: a held withdrawal stays 'pending' forever, so the failure would be permanent.
func TestListPendingSurvivesNullColumns(t *testing.T) {
	db, err := sql.Open("nullrows", "")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	txs, err := NewTransactionRepository(db, zap.NewNop()).ListPending(context.Background())
	if err != nil {
		t.Fatalf("ListPending failed on a NULL-bearing row — one such row returns ZERO rows and every "+
			"worker tick logs this instead of resolving anything: %v", err)
	}
	if len(txs) != 1 {
		t.Fatalf("got %d rows, want 1", len(txs))
	}
	if txs[0].TxHash != "" {
		t.Errorf(`NULL tx_hash must read as "", got %q`, txs[0].TxHash)
	}
	if txs[0].BlockNumber != 0 {
		t.Errorf("NULL block_number must read as 0, got %d", txs[0].BlockNumber)
	}
}

// GetByID is reachable from GET /api/v1/transactions/:id. It shares the SELECT list, so it shares the
// hazard — and independently of Phase 3: 32 of the 36 rows live on this database already have a NULL
// block_number (every row .NET wrote, because it omits the column too).
func TestGetByIDSurvivesNullColumns(t *testing.T) {
	db, err := sql.Open("nullrows", "")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	tx, err := NewTransactionRepository(db, zap.NewNop()).GetByID(context.Background(), "11111111-1111-1111-1111-111111111111")
	if err != nil {
		t.Fatalf("GetByID failed on a NULL-bearing row: %v", err)
	}
	if tx.TxHash != "" || tx.BlockNumber != 0 {
		t.Errorf(`want TxHash="" and BlockNumber=0, got %q / %d`, tx.TxHash, tx.BlockNumber)
	}
}
