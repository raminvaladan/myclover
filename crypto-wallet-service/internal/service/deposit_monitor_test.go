package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/internal/domain"
	"github.com/yourusername/crypto-wallet-service/pkg/logger"
)

// Phase 2 — the deposit ledger (#15, #16, #25).
//
// Every test here asks one question in a different shape: after this pass, does the cursor still mean
// "every deposit up to here is in the books"? The old monitor could not keep that promise — it advanced
// the watermark at the end of the loop no matter what happened inside it, so an address whose scan 429'd
// was skipped forever, and the filter compared block windows against the sender's clock.
//
// The rule under test throughout: the cursor may only move over a deposit we ACCOUNTED FOR. Anything
// else — chain silent, database silent, wallet missing — holds it, because a held cursor costs a repeated
// read and a wrongly advanced one costs a deposit nobody will ever look for again.

const testUser = "11111111-1111-1111-1111-111111111111"

// nowMs is read ONCE per test and threaded through, never called twice in one case: two calls
// straddling a millisecond boundary would make the assertion disagree with the fixture it was built
// from, and the test would fail a few times a day for no reason anybody could reproduce.
func nowMs() int64 { return time.Now().UnixMilli() }

// ─── fakes ────────────────────────────────────────────────────────────────────

type fakeDepositWalletRepo struct {
	addrs     []string
	listErr   error
	wallet    *domain.Wallet
	lookupErr error
}

func (f *fakeDepositWalletRepo) ListActiveDepositAddresses(context.Context) ([]string, error) {
	return f.addrs, f.listErr
}
func (f *fakeDepositWalletRepo) GetByDepositAddress(context.Context, string) (*domain.Wallet, error) {
	return f.wallet, f.lookupErr
}
func (f *fakeDepositWalletRepo) Create(context.Context, *domain.Wallet) error { return nil }
func (f *fakeDepositWalletRepo) GetByID(context.Context, string) (*domain.Wallet, error) {
	return nil, nil
}
func (f *fakeDepositWalletRepo) Update(context.Context, *domain.Wallet) error { return nil }
func (f *fakeDepositWalletRepo) ListByUserID(context.Context, string, domain.Pagination) ([]domain.Wallet, int64, error) {
	return nil, 0, nil
}

// fakeDepositTxRepo models `transactions` closely enough to be worth trusting — specifically it
// ENFORCES idx_transactions_tx_hash_user (UNIQUE (tx_hash, user_id) WHERE tx_hash IS NOT NULL), the
// index the migration calls the only thing standing between a re-scan and a double credit. An earlier
// version of this fake appended unconditionally, which would have made a double credit invisible to
// every test here: a double-credit bug and a passing suite at the same time. A fake that is more
// permissive than the database does not test the code, it tests the fake.
type fakeDepositTxRepo struct {
	mu        sync.Mutex
	created   []*domain.Transaction
	existsErr error
	createErr map[string]error // tx_hash -> error to return from Create
}

func (f *fakeDepositTxRepo) ExistsByTxHashAndUser(_ context.Context, txHash, userID string) (bool, error) {
	if f.existsErr != nil {
		return false, f.existsErr
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, tx := range f.created {
		if tx.TxHash == txHash && tx.UserID == userID {
			return true, nil
		}
	}
	return false, nil
}
func (f *fakeDepositTxRepo) Create(_ context.Context, tx *domain.Transaction) error {
	if err, ok := f.createErr[tx.TxHash]; ok {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, existing := range f.created {
		if existing.TxHash == tx.TxHash && existing.UserID == tx.UserID {
			// What Postgres does, translated exactly as the real repository translates it.
			return fmt.Errorf("%w: tx_hash=%s user=%s", domain.ErrDuplicateTransaction, tx.TxHash, tx.UserID)
		}
	}
	f.created = append(f.created, tx)
	return nil
}
func (f *fakeDepositTxRepo) creditedSun() int64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	var total int64
	for _, tx := range f.created {
		total += tx.Amount
	}
	return total
}
func (f *fakeDepositTxRepo) createdHashes() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, 0, len(f.created))
	for _, tx := range f.created {
		out = append(out, tx.TxHash)
	}
	return out
}
func (f *fakeDepositTxRepo) GetByTxHash(context.Context, string) (*domain.Transaction, error) {
	return nil, nil
}
func (f *fakeDepositTxRepo) ListPending(context.Context) ([]domain.Transaction, error) {
	return nil, nil
}
func (f *fakeDepositTxRepo) UpdateConfirmations(context.Context, string, int64, int) error {
	return nil
}
func (f *fakeDepositTxRepo) GetByID(context.Context, string) (*domain.Transaction, error) {
	return nil, nil
}
func (f *fakeDepositTxRepo) GetByWalletID(context.Context, string, domain.Pagination) ([]domain.Transaction, int64, error) {
	return nil, 0, nil
}
func (f *fakeDepositTxRepo) UpdateStatus(context.Context, string, string) error { return nil }

// fakeCursorStore is ONE map, because deposit_scan_cursors is one table: a SaveCursor must be visible
// to the next LoadCursors, exactly as a restart would see it.
//
// This used to be two maps (`loaded` and `saved`), which made every tick start from the same fixture no
// matter what the previous tick wrote — so no test could observe a cursor round-trip, which is the
// entire point of Phase 2. Adversarial review found a HIGH bug living in precisely that blind spot
// (an address with no deposits never got a row, so the seed floor silently became a ROLLING window).
// The fake is also monotonic, like the SQL: `where last_block_time < excluded.last_block_time`.
type fakeCursorStore struct {
	mu      sync.Mutex
	cursors map[string]int64
	writes  map[string]int // address -> how many times SaveCursor was called
	loadErr error
	saveErr error
}

func newCursorStore(initial map[string]int64) *fakeCursorStore {
	if initial == nil {
		initial = map[string]int64{}
	}
	return &fakeCursorStore{cursors: initial, writes: map[string]int{}}
}
func (f *fakeCursorStore) LoadCursors(context.Context, string) (map[string]int64, error) {
	if f.loadErr != nil {
		return nil, f.loadErr
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[string]int64, len(f.cursors))
	for k, v := range f.cursors {
		out[k] = v
	}
	return out, nil
}
func (f *fakeCursorStore) SaveCursor(_ context.Context, address, _ string, lastBlockTime int64) error {
	if f.saveErr != nil {
		return f.saveErr
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.writes[address]++
	if cur, ok := f.cursors[address]; ok && cur >= lastBlockTime {
		return nil // monotonic: the SQL's WHERE refuses the rewind, silently and without error
	}
	f.cursors[address] = lastBlockTime
	return nil
}

// savedFor reports the cursor a restart would read back, and whether a row exists at all. The second
// return is the one that matters for bug 1: "no row" means the seed floor gets recomputed next tick.
//
// Note it cannot distinguish "the fixture put it there" from "the scanner wrote it" — one table, one
// answer, same as production. Use wrote() to assert the scanner did or did not touch the row.
func (f *fakeCursorStore) savedFor(addr string) (int64, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	v, ok := f.cursors[addr]
	return v, ok
}

// wrote reports how many times the scanner called SaveCursor for this address. `wrote(a) == 0` is the
// assertion for "the cursor was held", which savedFor cannot express once a fixture has seeded a row.
func (f *fakeCursorStore) wrote(addr string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.writes[addr]
}

// seed places a pre-existing row, as a previous run of the service would have left it.
func (f *fakeCursorStore) seed(addr string, v int64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cursors[addr] = v
}

// ─── harness ──────────────────────────────────────────────────────────────────

// tgTx is one transaction in a canned /v1/accounts/{addr}/transactions page, in the exact shape
// TronGrid really returns (verified against nile.trongrid.io on 2026-07-17).
type tgTx struct {
	hash        string
	blockTime   int64 // block_timestamp — the chain's clock
	rawTime     int64 // raw_data.timestamp — the SIGNER's clock
	amountSun   int64
	contractRet string
	blockNumber int64
}

// tronGridPage serves the account-transactions endpoint, and HONOURS min_timestamp, order_by and limit
// the way the real one does — verified against nile.trongrid.io on 2026-07-17: min_timestamp filters and
// is inclusive, order_by=block_timestamp,asc sorts ascending, limit caps the page at 200.
//
// Modelling those three is not optional. The scanner's whole safety argument rests on reading FORWARD
// from the cursor and being truncated at the newest end rather than the oldest; a fake that ignores
// min_timestamp and order_by hands back a set the real API never would, and every test built on it
// would be checking a story instead of the code.
func tronGridPage(t *testing.T, toAddrHex string, txs []tgTx, status int) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if status != http.StatusOK {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"success":false,"error":"rate limited"}`))
			return
		}

		q := r.URL.Query()
		out := make([]tgTx, 0, len(txs))
		if minTs := q.Get("min_timestamp"); minTs != "" {
			min, err := strconv.ParseInt(minTs, 10, 64)
			if err != nil {
				t.Errorf("bad min_timestamp %q", minTs)
			}
			for _, tx := range txs {
				if tx.blockTime >= min { // inclusive, like the real endpoint
					out = append(out, tx)
				}
			}
		} else {
			out = append(out, txs...)
		}

		asc := strings.HasSuffix(q.Get("order_by"), ",asc")
		sort.SliceStable(out, func(i, j int) bool {
			if asc {
				return out[i].blockTime < out[j].blockTime
			}
			return out[i].blockTime > out[j].blockTime
		})

		if lim := q.Get("limit"); lim != "" {
			n, err := strconv.Atoi(lim)
			if err != nil || n <= 0 || n > 200 {
				// The real API answers 400 above 200; anything else here is a bug in the caller.
				t.Errorf("bad limit %q", lim)
			} else if len(out) > n {
				out = out[:n]
			}
		}

		body := `{"success":true,"data":[`
		for i, tx := range out {
			if i > 0 {
				body += ","
			}
			body += fmt.Sprintf(`{
				"txID":%q,
				"ret":[{"contractRet":%q,"fee":0}],
				"blockNumber":%d,
				"block_timestamp":%d,
				"raw_data":{
					"timestamp":%d,
					"contract":[{"type":"TransferContract","parameter":{"value":{
						"amount":%d,"owner_address":"41a614f803b6fd780986a42c78ec9c7f77e6ded13c","to_address":%q
					}}}]
				}
			}`, tx.hash, tx.contractRet, tx.blockNumber, tx.blockTime, tx.rawTime, tx.amountSun, toAddrHex)
		}
		body += `]}`
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv
}

type harness struct {
	mon     *NativeDepositMonitor
	txRepo  *fakeDepositTxRepo
	cursors *fakeCursorStore
	addr    string
}

// newHarness wires a monitor against a canned TronGrid page. The deposit address is derived from the
// hex the fake server echoes back, so the monitor's own base58 decode decides what counts as "in" —
// direction is never faked.
func newHarness(t *testing.T, txs []tgTx, httpStatus int, cursors *fakeCursorStore, txRepo *fakeDepositTxRepo) *harness {
	t.Helper()
	const toHex = "41285fbf3c6b7ea6b0e1ba1b1e1e0e0e0e0e0e0e0e"
	addr := tronHexToBase58(toHex)
	if addr == toHex {
		t.Fatalf("test address does not decode; base58 conversion failed")
	}

	srv := tronGridPage(t, toHex, txs, httpStatus)
	cfg := &config.Config{}
	cfg.Tron.RPCURL = srv.URL
	cfg.Tron.Network = "nile"
	// The finality gate runs at production depth. newHarness then seeds a head far above every fixture's
	// block number (see deepHead), so by default every fixture transfer is buried deep enough to credit
	// and behaves as it did before the gate existed — the cursor/dedup/clock tests below are about OTHER
	// properties and must not have to reason about depth. The gate's own behaviour is exercised only by
	// the tests that replace headBlock with a head close to a transfer's own block number.
	cfg.Tron.Confirmations = 19

	walletRepo := &fakeDepositWalletRepo{
		addrs: []string{addr},
		wallet: &domain.Wallet{
			ID:     uuid.MustParse("22222222-2222-2222-2222-222222222222"),
			UserID: testUser,
		},
	}
	mon := NewNativeDepositMonitor(NewBlockchainService(cfg, logger.NewTestLogger()), logger.NewTestLogger()).
		WithRepositories(walletRepo, txRepo).
		WithCursorStore(cursors)
	mon.headBlock = deepHead(txs)
	return &harness{mon: mon, txRepo: txRepo, cursors: cursors, addr: addr}
}

// deepHead returns a headBlock stand-in whose height is comfortably past every transfer in the fixture,
// so the finality gate admits them all — the test equivalent of "the chain has long since buried these
// blocks". Tests that exercise the gate itself replace it with a head close to a transfer's own block
// number, so a transfer can be made shallow (held) or deep (credited) on demand.
func deepHead(txs []tgTx) func(context.Context) (int64, bool) {
	var maxBN int64
	for _, tx := range txs {
		if tx.blockNumber > maxBN {
			maxBN = tx.blockNumber
		}
	}
	head := maxBN + 1000
	return func(context.Context) (int64, bool) { return head, true }
}

func newDepositTxRepo() *fakeDepositTxRepo {
	return &fakeDepositTxRepo{createErr: map[string]error{}}
}

// ─── #16: the chain's clock, not the sender's ─────────────────────────────────

// The bug: GetTRXTransactions filled Timestamp from raw_data.timestamp — the clock of whoever signed
// the transaction — while the query ordered by block_timestamp. The monitor then filtered its scan
// window with the sender's clock. A depositor whose wallet clock ran two minutes slow produced a
// transaction that looked older than the watermark and was never credited.
func TestGetTRXTransactions_UsesBlockTimeNotSenderClock(t *testing.T) {
	const toHex = "41285fbf3c6b7ea6b0e1ba1b1e1e0e0e0e0e0e0e0e"
	addr := tronHexToBase58(toHex)
	srv := tronGridPage(t, toHex, []tgTx{{
		hash:        "aa11",
		blockTime:   1_783_926_084_000, // the chain accepted it here
		rawTime:     1_783_925_964_000, // the sender's clock, 2 minutes slow
		amountSun:   5_000_000,
		contractRet: "SUCCESS",
		blockNumber: 69_140_598,
	}}, http.StatusOK)

	cfg := &config.Config{}
	cfg.Tron.RPCURL = srv.URL
	svc := NewBlockchainService(cfg, logger.NewTestLogger())

	txs, err := svc.GetTRXTransactions(context.Background(), addr)
	if err != nil {
		t.Fatalf("GetTRXTransactions: %v", err)
	}
	if len(txs) != 1 {
		t.Fatalf("want 1 tx, got %d", len(txs))
	}
	got := txs[0]
	if got.BlockTime != 1_783_926_084_000 {
		t.Errorf("BlockTime = %d, want the chain's block_timestamp 1783926084000 (got the sender's clock?)", got.BlockTime)
	}
	if got.BlockNumber != 69_140_598 {
		t.Errorf("BlockNumber = %d, want 69140598 — the ledger used to record 0", got.BlockNumber)
	}
	if got.ContractRet != "SUCCESS" {
		t.Errorf("ContractRet = %q, want SUCCESS", got.ContractRet)
	}
	if got.Type != "in" {
		t.Errorf("Type = %q, want in", got.Type)
	}
}

// A slow sender clock must not hide a real deposit. This is the user-visible half of #16: with the old
// filter the transaction below (raw clock BEFORE the cursor, block time AFTER it) was skipped.
func TestScan_CreditsDepositWhoseSenderClockIsBehindTheCursor(t *testing.T) {
	now := nowMs()
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{{
		hash:        "slowclock",
		blockTime:   now - 60_000,    // mined a minute ago — comfortably after any cursor
		rawTime:     now - 7_200_000, // signer's clock two hours behind
		amountSun:   9_000_000,
		contractRet: "SUCCESS",
		blockNumber: 5,
	}}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, now-3_600_000) // cursor one hour back

	h.mon.scan(context.Background())

	if got := h.txRepo.createdHashes(); len(got) != 1 || got[0] != "slowclock" {
		t.Fatalf("deposit not credited: created=%v — the sender's clock is filtering again", got)
	}
}

// ─── #15: an error is not a result ────────────────────────────────────────────

// The heart of the finding: the old pass `continue`d past an address whose scan errored, then advanced
// the watermark for it anyway. One 429 and that window was skipped forever, invisible to the books and
// to the user. The cursor must not move when we never looked.
func TestScan_ChainErrorHoldsTheCursor(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, nil, http.StatusTooManyRequests, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)

	h.mon.scan(context.Background())

	if n := h.cursors.wrote(h.addr); n != 0 {
		t.Fatalf("SaveCursor called %d time(s) after a 429 — the window is now skipped forever (#15)", n)
	}
	if got, _ := h.cursors.savedFor(h.addr); got != 1_000 {
		t.Fatalf("cursor moved to %d after a 429, want it held at 1000", got)
	}
}

// ─── #25: the watermark outlives the process ──────────────────────────────────

// The old monitor seeded lastChecked to now-1h on every boot, so an outage longer than an hour dropped
// every deposit in the gap. The cursor must come from the store, and a deposit older than an hour but
// newer than the stored cursor must still be credited — that is exactly the deposit #25 lost.
func TestScan_UsesStoredCursorNotAFreshOneHourWindow(t *testing.T) {
	now := nowMs()
	depositAt := now - 5_400_000 // 90 minutes ago: OUTSIDE the old 1-hour boot window
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{{
		hash:        "afteroutage",
		blockTime:   depositAt,
		rawTime:     depositAt,
		amountSun:   3_000_000,
		contractRet: "SUCCESS",
		blockNumber: 7,
	}}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, now-10_800_000) // we last scanned 3 hours ago

	h.mon.scan(context.Background())

	if got := h.txRepo.createdHashes(); len(got) != 1 || got[0] != "afteroutage" {
		t.Fatalf("deposit from the outage window not credited: created=%v (#25)", got)
	}
	if got, _ := h.cursors.savedFor(h.addr); got != depositAt {
		t.Errorf("cursor = %d, want the credited deposit's block time %d", got, depositAt)
	}
}

// A SEEDED address with nothing new must not have its cursor moved by the local clock. Writing
// time.Now() here would be the clock-mixing bug all over again: a block mined before now but indexed
// after this pass would fall behind the watermark and never be seen.
//
// (An UNSEEDED address is the opposite case and must get its row written — see
// TestScan_UnseededAddressGetsACursorEvenWithNoDeposits. The two together are the whole rule: write the
// floor once, then only ever move on block time.)
func TestScan_QuietSeededAddressDoesNotAdvanceTheCursor(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, nil, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 5_000)

	h.mon.scan(context.Background())

	if n := h.cursors.wrote(h.addr); n != 0 {
		t.Fatalf("SaveCursor called %d time(s) for a seeded address with no deposits — moved from a local clock?", n)
	}
	if got, _ := h.cursors.savedFor(h.addr); got != 5_000 {
		t.Fatalf("cursor = %d, want it untouched at 5000", got)
	}
}

// ─── the cursor may only cross what is accounted for ──────────────────────────

// TronGrid returns newest-first. A later success must not carry the cursor over an earlier failure and
// bury it — the whole point of the watermark is that everything below it is settled.
func TestScan_NeverAdvancesPastAnUnaccountedDeposit(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	txRepo.createErr["broken"] = errors.New("connection reset")

	h := newHarness(t, []tgTx{
		{hash: "newer", blockTime: 9_000, rawTime: 9_000, amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: 3},
		{hash: "broken", blockTime: 8_000, rawTime: 8_000, amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: 2},
		{hash: "older", blockTime: 7_000, rawTime: 7_000, amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)

	h.mon.scan(context.Background())

	got, ok := h.cursors.savedFor(h.addr)
	if !ok {
		t.Fatalf("cursor not saved at all; the older deposit was accounted for and should have moved it")
	}
	if got >= 8_000 {
		t.Fatalf("cursor = %d, which is at or past the failed deposit at 8000 — it will never be retried", got)
	}
	if got != 7_999 {
		t.Errorf("cursor = %d, want 7999 (just below the oldest unaccounted deposit)", got)
	}
}

// A unique violation is the database saying "already in the books". Reading it as a failure would pin
// this address's cursor to a transaction that is fully settled and retry the same rejected insert every
// 15 seconds, forever. This is the mirror of #15: there an error was misread as a result; here a result
// must not be misread as an error.
func TestScan_DuplicateIsAConfirmationNotAFailure(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	txRepo.createErr["dupe"] = fmt.Errorf("%w: tx_hash=dupe", domain.ErrDuplicateTransaction)

	h := newHarness(t, []tgTx{
		{hash: "dupe", blockTime: 6_000, rawTime: 6_000, amountSun: 2_000_000, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)

	h.mon.scan(context.Background())

	got, ok := h.cursors.savedFor(h.addr)
	if !ok || got != 6_000 {
		t.Fatalf("cursor = %d (saved=%v), want 6000 — a duplicate means settled, so the cursor must pass it", got, ok)
	}
}

// The dedup read failing is "we do not know", not "never seen". Swallowing it (`existing, _ := ...`) is
// what the old code did, and it is the same bug as #15 wearing a different hat.
func TestScan_DedupReadErrorHoldsTheCursor(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	txRepo.existsErr = errors.New("db unreachable")

	h := newHarness(t, []tgTx{
		{hash: "unknown", blockTime: 6_000, rawTime: 6_000, amountSun: 2_000_000, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)

	h.mon.scan(context.Background())

	// The cursor may move up to — but never onto — the transfer we could not account for. Landing at
	// 5999 is correct and useful: the next tick's min_timestamp of 5999 returns the 6000 transfer again
	// and retries it. Reaching 6000 would bury it.
	got, _ := h.cursors.savedFor(h.addr)
	if got >= 6_000 {
		t.Fatalf("cursor = %d, at or past the transfer whose dedup never answered — it will never be retried", got)
	}
	if hashes := h.txRepo.createdHashes(); len(hashes) != 0 {
		t.Fatalf("credited %v without knowing whether it was already recorded", hashes)
	}
}

// Cursors unreadable means we do not know what has been credited. Scanning anyway would mean inventing
// a watermark, and every wrong guess is a skipped deposit or a wave of rejected inserts.
//
// The block time here has to be RECENT. An earlier version of this test used 6000 (i.e. 1970), which
// made it vacuous: with the guard removed the scan proceeds against a nil cursor map, falls back to the
// one-hour seed floor, and filters a 1970 transaction out anyway — so the test passed whether or not
// the guard existed. Mutation testing is what caught that; the fixture has to be able to tell the two
// worlds apart or it is only testing itself.
func TestScan_CursorLoadErrorSkipsTheWholeTick(t *testing.T) {
	now := nowMs()
	cursors := newCursorStore(map[string]int64{})
	cursors.loadErr = errors.New("db unreachable")
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{
		{hash: "x", blockTime: now - 30_000, rawTime: now - 30_000, amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK, cursors, txRepo)

	h.mon.scan(context.Background())

	if got := h.txRepo.createdHashes(); len(got) != 0 {
		t.Fatalf("credited %v while the cursors were unknown — the watermark was invented", got)
	}
}

// An address we have never scanned looks back one hour and no further. This bounds the FIRST pass of a
// fresh deployment: reaching into arbitrary history and crediting whatever is found there is a
// deliberate operation, not something a deploy should do on its own.
func TestScan_UnseededAddressLooksBackOneHourOnly(t *testing.T) {
	now := nowMs()
	cursors := newCursorStore(map[string]int64{}) // no cursor for this address
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{
		{hash: "recent", blockTime: now - 600_000, rawTime: now - 600_000, amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: 2},
		{hash: "ancient", blockTime: now - 7_200_000, rawTime: now - 7_200_000, amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK, cursors, txRepo)

	h.mon.scan(context.Background())

	got := h.txRepo.createdHashes()
	if len(got) != 1 || got[0] != "recent" {
		t.Fatalf("created %v, want only [recent]: a deposit inside the seed window must be credited and one two hours old must not", got)
	}
}

// ─── the seed floor must be a starting point, not a rolling window ────────────

// The bug this locks down (found by adversarial review, HIGH): the cursor row was only ever written
// when a deposit was CREDITED, so an address that had never received one never got a row — and
// `seedFloor` was therefore recomputed from the clock on every tick. A persistence fix that silently
// behaved like a rolling one-hour window, which is #25 itself.
//
// The address here is scanned healthily and has nothing to credit. It must STILL end up with a row: a
// scan that found nothing is knowledge too, and it is the difference between "we started looking here"
// and "we start looking an hour ago, forever".
func TestScan_UnseededAddressGetsACursorEvenWithNoDeposits(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, nil, http.StatusOK, cursors, txRepo)

	h.mon.scan(context.Background())

	if _, ok := h.cursors.savedFor(h.addr); !ok {
		t.Fatal("no cursor row after a successful scan of an unseeded address — the seed floor is a ROLLING window and #25 is unfixed for every first-time depositor")
	}
}

// The end-to-end shape of #25, across a real two-hour outage. This is the test that would have caught
// the rolling-window bug, and it needs three things the original suite lacked: a cursor store that
// round-trips, two ticks, and a CLOCK THAT MOVES between them.
//
// 12:00 — a brand-new user's address is scanned. Nothing there yet.
// 12:30 — their first deposit, 500 TRX, lands.
// 12:00→14:00 — the service is down (or TronGrid is 429ing every call).
// 14:00 — recovery scan. The deposit must be credited.
//
// It hangs entirely on what 12:00 wrote down. With a persisted floor the cursor says 11:00, the deposit
// at 12:30 is newer, and it is credited. With the rolling window the recovery tick invents 13:00, the
// deposit is 90 minutes old, and it is gone — on the highest-stakes deposit a user ever makes, their
// first.
func TestScan_FirstEverDepositSurvivesATwoHourOutage(t *testing.T) {
	const (
		noon      = int64(1_784_200_000_000)
		depositAt = noon + 30*60_000  // 12:30
		recovery  = noon + 2*3600_000 // 14:00
	)
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()

	// ── 12:00: first scan of a new address; the chain has nothing for it yet.
	h1 := newHarness(t, nil, http.StatusOK, cursors, txRepo)
	h1.mon.nowMs = func() int64 { return noon }
	h1.mon.scan(context.Background())

	firstCursor, ok := h1.cursors.savedFor(h1.addr)
	if !ok {
		t.Fatal("12:00 scan wrote no cursor — the floor will be recomputed every tick and this test's premise is already lost")
	}
	if firstCursor != noon-3600_000 {
		t.Fatalf("cursor after the 12:00 scan = %d, want 11:00 (%d)", firstCursor, noon-3600_000)
	}

	// ── 12:30 the deposit lands. ── 14:00 the service comes back.
	h2 := newHarness(t, []tgTx{
		{hash: "firstever", blockTime: depositAt, rawTime: depositAt, amountSun: 500_000_000, contractRet: "SUCCESS", blockNumber: 9},
	}, http.StatusOK, cursors, txRepo)
	h2.mon.nowMs = func() int64 { return recovery }
	h2.mon.scan(context.Background())

	if got := txRepo.createdHashes(); len(got) != 1 || got[0] != "firstever" {
		t.Fatalf("created %v, want [firstever]: the user's first-ever 500 TRX deposit was dropped by the recovery scan (#25). Cursor at 12:00 was %d; a rolling floor would have invented %d",
			got, firstCursor, recovery-3600_000)
	}
	if got := txRepo.creditedSun(); got != 500_000_000 {
		t.Errorf("credited %d sun, want 500000000", got)
	}
}

// ─── the chain's verdict ──────────────────────────────────────────────────────

func TestScan_ContractRet(t *testing.T) {
	cases := []struct {
		name        string
		contractRet string
		wantCredit  bool
		why         string
	}{
		{"success is credited", "SUCCESS", true, ""},
		{"reverted transfer is not money", "REVERT", false, "the chain says it never moved"},
		{"out of energy is not money", "OUT_OF_ENERGY", false, "the chain says it never moved"},
		{
			"missing verdict still credits", "", true,
			"a node that stops populating ret must not silently halt every deposit on the platform",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cursors := newCursorStore(map[string]int64{})
			txRepo := newDepositTxRepo()
			h := newHarness(t, []tgTx{
				{hash: "v", blockTime: 6_000, rawTime: 6_000, amountSun: 1_000_000, contractRet: tc.contractRet, blockNumber: 1},
			}, http.StatusOK, cursors, txRepo)
			h.cursors.seed(h.addr, 1_000)

			h.mon.scan(context.Background())

			credited := len(h.txRepo.createdHashes()) == 1
			if credited != tc.wantCredit {
				t.Fatalf("contractRet=%q credited=%v, want %v — %s", tc.contractRet, credited, tc.wantCredit, tc.why)
			}
		})
	}
}

// ─── the finality gate: credit only what the chain has made irreversible ──────

// The risk this closes (Ramin's mainnet finding): a native deposit was booked 'completed' the instant
// it appeared in a block — one confirmation — so the platform told a user their coin had arrived while a
// reorg could still take it back. A TRON block is irreversible only once it is buried ~19 SR
// confirmations deep (what TronScan calls "confirmed"), the same bar withdrawals and payouts already
// wait for. Below it a transfer is real but reversible, so it is held — not credited — and re-examined
// next tick.
//
// Here the deposit sits in block 100. First tick: the head is only 5 blocks on, far short of 19, so
// nothing is credited and the cursor is held below it. Second tick: the chain has reached 19 deep, and
// the very same transfer is now credited. One transfer, two verdicts, decided purely by depth.
func TestScan_ShallowDepositIsHeldThenCreditedOnceBuried(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{
		{hash: "fresh", blockTime: 6_000, rawTime: 6_000, amountSun: 5_000_000, contractRet: "SUCCESS", blockNumber: 100},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)

	// 5 confirmations — not yet irreversible.
	h.mon.headBlock = func(context.Context) (int64, bool) { return 105, true }
	h.mon.scan(context.Background())

	if got := h.txRepo.createdHashes(); len(got) != 0 {
		t.Fatalf("credited a deposit only 5 blocks deep: %v — the finality gate is open", got)
	}
	if got, _ := h.cursors.savedFor(h.addr); got >= 6_000 {
		t.Fatalf("cursor = %d, at or past a deposit that is not yet irreversible — it will never be re-examined", got)
	}

	// 19 confirmations — irreversible. The same transfer must now be credited.
	h.mon.headBlock = func(context.Context) (int64, bool) { return 119, true }
	h.mon.scan(context.Background())

	if got := h.txRepo.createdHashes(); len(got) != 1 || got[0] != "fresh" {
		t.Fatalf("deposit not credited once buried 19 deep: %v", got)
	}
}

// The confirmations bar is only as good as the head we measure against, so a head we could not read is
// fail-closed: we do not credit on an unknown (effectively zero) depth, we skip the whole tick and try
// again. Same rule as an unreadable cursor store — a 15-second wait beats a credit that never finalizes.
func TestScan_UnreadableChainHeadSkipsTheTick(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{
		{hash: "waiting", blockTime: 6_000, rawTime: 6_000, amountSun: 5_000_000, contractRet: "SUCCESS", blockNumber: 100},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)
	h.mon.headBlock = func(context.Context) (int64, bool) { return 0, false } // chain unreachable

	h.mon.scan(context.Background())

	if got := h.txRepo.createdHashes(); len(got) != 0 {
		t.Fatalf("credited %v with the chain head unknown — depth was assumed, not measured", got)
	}
	if n := h.cursors.wrote(h.addr); n != 0 {
		t.Fatalf("cursor written %d time(s) on a tick that never learned the head", n)
	}
}

// Depth is per-transfer and the page is oldest-first, so one pass can legitimately credit a deep
// transfer and hold a fresher one behind it. The cursor must then land BETWEEN them: past the one that
// finalized, below the one that has not — or the fresh deposit is buried and never credited. Here
// 'buried' (block 100) is deep against a head of 210 and 'fresh' (block 200) is only 10 confirmations in.
func TestScan_CreditsBuriedDepositButHoldsTheFreshOne(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{
		{hash: "buried", blockTime: 7_000, rawTime: 7_000, amountSun: 3_000_000, contractRet: "SUCCESS", blockNumber: 100},
		{hash: "fresh", blockTime: 9_000, rawTime: 9_000, amountSun: 4_000_000, contractRet: "SUCCESS", blockNumber: 200},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)
	h.mon.headBlock = func(context.Context) (int64, bool) { return 210, true } // buried: 110 deep; fresh: 10 deep

	h.mon.scan(context.Background())

	if got := h.txRepo.createdHashes(); len(got) != 1 || got[0] != "buried" {
		t.Fatalf("want only [buried] credited (fresh is not final yet), got %v", got)
	}
	got, ok := h.cursors.savedFor(h.addr)
	if !ok || got < 7_000 {
		t.Fatalf("cursor = %d (saved=%v), want it past the credited 'buried' deposit (>=7000)", got, ok)
	}
	if got >= 9_000 {
		t.Fatalf("cursor = %d, at or past the not-yet-final 'fresh' deposit — it will never be re-examined", got)
	}
}

// ─── boundaries ───────────────────────────────────────────────────────────────

// Two transfers can share a block time, and block times are coarse. A transaction sitting exactly on
// the cursor must be re-examined rather than assumed handled — the dedup makes a second look free,
// whereas assuming drops it forever.
func TestScan_TransferOnTheCursorBoundaryIsReExamined(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{
		{hash: "onboundary", blockTime: 5_000, rawTime: 5_000, amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 5_000) // cursor sits exactly on it

	h.mon.scan(context.Background())

	if got := h.txRepo.createdHashes(); len(got) != 1 {
		t.Fatalf("transfer sharing the cursor's millisecond was dropped: created=%v", got)
	}
}

// A transfer addressed to somebody else is not a deposit.
//
// (This test used to claim it also covered zero-value transfers. It did not — the fixture held a single
// 1 TRX outgoing transfer and no zero-value row at all, so `tx.AmountSun <= 0` was never exercised. The
// comment described a test that was not there. Zero value now has its own case below.)
func TestScan_IgnoresOutgoing(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	const other = "41999999999999999999999999999999999999999a"
	addr := tronHexToBase58("41285fbf3c6b7ea6b0e1ba1b1e1e0e0e0e0e0e0e0e")
	srv := tronGridPage(t, other, []tgTx{
		{hash: "outgoing", blockTime: 6_000, rawTime: 6_000, amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK)
	cfg := &config.Config{}
	cfg.Tron.RPCURL = srv.URL
	cfg.Tron.Network = "nile"
	walletRepo := &fakeDepositWalletRepo{
		addrs:  []string{addr},
		wallet: &domain.Wallet{ID: uuid.MustParse("22222222-2222-2222-2222-222222222222"), UserID: testUser},
	}
	mon := NewNativeDepositMonitor(NewBlockchainService(cfg, logger.NewTestLogger()), logger.NewTestLogger()).
		WithRepositories(walletRepo, txRepo).
		WithCursorStore(cursors)
	mon.headBlock = func(context.Context) (int64, bool) { return 1_000_000, true } // head far past these blocks — gate admits them
	cursors.seed(addr, 1_000)

	mon.scan(context.Background())

	if got := txRepo.createdHashes(); len(got) != 0 {
		t.Fatalf("credited a transfer that was not incoming: %v", got)
	}
}

// A zero-value transfer to our address credits nothing — TRON dust/address-poisoning spray is real, and
// a 0 TRX "deposit" is a notification, not money.
func TestScan_IgnoresZeroValue(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{
		{hash: "dust", blockTime: 6_000, rawTime: 6_000, amountSun: 0, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)

	h.mon.scan(context.Background())

	if got := h.txRepo.createdHashes(); len(got) != 0 {
		t.Fatalf("credited a zero-value transfer: %v", got)
	}
	// It was still READ, so the cursor is allowed past it — otherwise one dust transfer pins the
	// address forever.
	if got, ok := h.cursors.savedFor(h.addr); !ok || got != 6_000 {
		t.Errorf("cursor = %d (saved=%v), want 6000: a row we read and owe nothing on must not pin the cursor", got, ok)
	}
}

// Dust below minCreditSun (TRON address-poisoning spray) is not booked — it adds nothing spendable and
// litters the feed with "+0.00" rows. But it is still READ, so the cursor moves past it; otherwise a
// single 1-sun poison transfer would pin the address forever. A transfer AT the threshold is real money.
func TestScan_DustBelowThresholdIsNotCredited(t *testing.T) {
	cases := []struct {
		name       string
		amountSun  int64
		wantCredit bool
	}{
		{"1 sun poison", 1, false},
		{"6 sun poison", 6, false},
		{"just below threshold", minCreditSun - 1, false},
		{"exactly at threshold", minCreditSun, true},
		{"real deposit", 2_000_000, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cursors := newCursorStore(map[string]int64{})
			txRepo := newDepositTxRepo()
			h := newHarness(t, []tgTx{
				{hash: "d", blockTime: 6_000, rawTime: 6_000, amountSun: tc.amountSun, contractRet: "SUCCESS", blockNumber: 100},
			}, http.StatusOK, cursors, txRepo)
			h.cursors.seed(h.addr, 1_000)

			h.mon.scan(context.Background())

			credited := len(h.txRepo.createdHashes()) == 1
			if credited != tc.wantCredit {
				t.Fatalf("amount %d sun credited=%v, want %v", tc.amountSun, credited, tc.wantCredit)
			}
			// Read either way → the cursor must advance past it (dust must never pin the address).
			if got, ok := h.cursors.savedFor(h.addr); !ok || got != 6_000 {
				t.Errorf("cursor = %d (saved=%v), want 6000: a read row must advance the cursor", got, ok)
			}
		})
	}
}

// ─── the page boundary ────────────────────────────────────────────────────────

// The bug this locks down (found by adversarial review, HIGH): the scan read NEWEST-first, so a full
// page cut off the OLDEST transfers — exactly the ones the cursor was about to advance over. It logged
// a warning and advanced anyway, burying them forever.
//
// Reading forward from the cursor inverts that: a full page truncates the newest end, which is the part
// we have not reached yet, and the cursor stops where the reading stopped. Nothing is skipped; the next
// tick continues. Here 250 transfers sit past the cursor — more than one page — and the oldest, largest
// one must survive.
func TestScan_FullPageDoesNotSkipTheOldestTransfers(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()

	txs := []tgTx{{hash: "victim", blockTime: 1_000, rawTime: 1_000, amountSun: 10_000_000_000, contractRet: "SUCCESS", blockNumber: 1}}
	for i := 0; i < 250; i++ {
		txs = append(txs, tgTx{
			hash: fmt.Sprintf("flood%03d", i), blockTime: int64(2_000 + i), rawTime: int64(2_000 + i),
			amountSun: 1_000, contractRet: "SUCCESS", blockNumber: int64(2 + i),
		})
	}
	h := newHarness(t, txs, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 500)

	h.mon.scan(context.Background()) // tick 1: reads the oldest 200

	credited := h.txRepo.createdHashes()
	if len(credited) == 0 || credited[0] != "victim" {
		t.Fatalf("the oldest transfer was not read first: got %v — a full page is hiding it", credited)
	}
	if h.txRepo.creditedSun() < 10_000_000_000 {
		t.Fatalf("the 10,000 TRX deposit was not credited; a flood of newer transfers buried it")
	}

	h.mon.scan(context.Background()) // tick 2: continues from the cursor

	if got := len(h.txRepo.createdHashes()); got != 251 {
		t.Errorf("after two ticks credited %d of 251 transfers — the scan is not making contiguous progress", got)
	}
}

// A page that is full of rows the scanner does not care about must still move the cursor, or the same
// page is re-fetched every 15 seconds forever and no deposit behind it is ever reached. The cursor
// tracks what was READ, not what was credited.
func TestScan_PageOfNonDepositsStillAdvancesTheCursor(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	const other = "41999999999999999999999999999999999999999a"
	addr := tronHexToBase58("41285fbf3c6b7ea6b0e1ba1b1e1e0e0e0e0e0e0e0e")
	// Every row is a transfer to somebody else: read, irrelevant, owed nothing.
	var txs []tgTx
	for i := 0; i < 10; i++ {
		txs = append(txs, tgTx{hash: fmt.Sprintf("other%02d", i), blockTime: int64(3_000 + i), rawTime: int64(3_000 + i),
			amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: int64(i)})
	}
	srv := tronGridPage(t, other, txs, http.StatusOK)
	cfg := &config.Config{}
	cfg.Tron.RPCURL = srv.URL
	cfg.Tron.Network = "nile"
	walletRepo := &fakeDepositWalletRepo{
		addrs:  []string{addr},
		wallet: &domain.Wallet{ID: uuid.MustParse("22222222-2222-2222-2222-222222222222"), UserID: testUser},
	}
	mon := NewNativeDepositMonitor(NewBlockchainService(cfg, logger.NewTestLogger()), logger.NewTestLogger()).
		WithRepositories(walletRepo, txRepo).
		WithCursorStore(cursors)
	mon.headBlock = func(context.Context) (int64, bool) { return 1_000_000, true } // head far past these blocks — gate admits them
	cursors.seed(addr, 500)

	mon.scan(context.Background())

	got, ok := cursors.savedFor(addr)
	if !ok || got != 3_009 {
		t.Fatalf("cursor = %d (saved=%v), want 3009 — a page with nothing to credit must still advance, or the scan never makes progress", got, ok)
	}
}

// ─── re-scanning is genuinely free ────────────────────────────────────────────

// The claim the whole design rests on: re-reading a window cannot double-credit. Run the same page
// through five ticks against a fake that enforces the real unique index, and check the money.
func TestScan_RepeatedTicksCreditExactlyOnce(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{
		{hash: "once", blockTime: 6_000, rawTime: 6_000, amountSun: 250_000_000, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)

	for i := 0; i < 5; i++ {
		h.mon.scan(context.Background())
	}

	if got := h.txRepo.createdHashes(); len(got) != 1 {
		t.Fatalf("5 ticks credited %d rows, want 1: %v", len(got), got)
	}
	if got := h.txRepo.creditedSun(); got != 250_000_000 {
		t.Fatalf("credited %d sun across 5 ticks, want 250000000 exactly", got)
	}
}

// A wallet lookup that errors is not "no wallet". The old code merged the two and dropped the transfer.
func TestScan_WalletLookupErrorHoldsTheCursor(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	const toHex = "41285fbf3c6b7ea6b0e1ba1b1e1e0e0e0e0e0e0e0e"
	addr := tronHexToBase58(toHex)
	srv := tronGridPage(t, toHex, []tgTx{
		{hash: "lost", blockTime: 6_000, rawTime: 6_000, amountSun: 1_000_000, contractRet: "SUCCESS", blockNumber: 1},
	}, http.StatusOK)
	cfg := &config.Config{}
	cfg.Tron.RPCURL = srv.URL
	cfg.Tron.Network = "nile"
	walletRepo := &fakeDepositWalletRepo{addrs: []string{addr}, lookupErr: errors.New("db unreachable")}
	mon := NewNativeDepositMonitor(NewBlockchainService(cfg, logger.NewTestLogger()), logger.NewTestLogger()).
		WithRepositories(walletRepo, txRepo).
		WithCursorStore(cursors)
	mon.headBlock = func(context.Context) (int64, bool) { return 1_000_000, true } // head far past these blocks — gate admits them
	cursors.seed(addr, 1_000)

	mon.scan(context.Background())

	// As with a failed dedup: the cursor may creep up to the transfer but never onto it, so the next
	// tick still sees it and retries.
	if got, _ := cursors.savedFor(addr); got >= 6_000 {
		t.Fatalf("cursor = %d, at or past the transfer whose owner we never learned — it will never be retried", got)
	}
	if got := txRepo.createdHashes(); len(got) != 0 {
		t.Fatalf("credited %v without knowing who owns the address", got)
	}
}

// The deposit row must carry the network the service is bound to, and the block it landed in.
func TestScan_RecordsNetworkAndBlockNumber(t *testing.T) {
	cursors := newCursorStore(map[string]int64{})
	txRepo := newDepositTxRepo()
	h := newHarness(t, []tgTx{
		{hash: "meta", blockTime: 6_000, rawTime: 6_000, amountSun: 4_200_000, contractRet: "SUCCESS", blockNumber: 69_140_598},
	}, http.StatusOK, cursors, txRepo)
	h.cursors.seed(h.addr, 1_000)

	h.mon.scan(context.Background())

	if len(txRepo.created) != 1 {
		t.Fatalf("want 1 created tx, got %d", len(txRepo.created))
	}
	got := txRepo.created[0]
	if got.Network != "tron_nile" {
		t.Errorf("Network = %q, want tron_nile", got.Network)
	}
	if got.BlockNumber != 69_140_598 {
		t.Errorf("BlockNumber = %d, want 69140598 — this used to be hardcoded 0", got.BlockNumber)
	}
	if got.TxType != "deposit" || got.Status != "completed" || got.Currency != "TRX" {
		t.Errorf("got type=%q status=%q currency=%q", got.TxType, got.Status, got.Currency)
	}
	if got.Amount != 4_200_000 {
		t.Errorf("Amount = %d, want 4200000", got.Amount)
	}
}
