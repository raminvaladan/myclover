package service

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
	"github.com/yourusername/crypto-wallet-service/internal/domain"
	"go.uber.org/zap"
)

type ExtendedWalletRepository interface {
	WalletRepository
	GetByDepositAddress(ctx context.Context, address string) (*domain.Wallet, error)
	ListActiveDepositAddresses(ctx context.Context) ([]string, error)
}

type ExtendedTxRepository interface {
	TransactionRepository
	// ExistsByTxHashAndUser is the deposit scanner's dedup.
	//
	// It replaced GetByTxHash, which is deleted rather than left lying around: `WHERE tx_hash = $1`
	// through QueryRowContext returns an ARBITRARY row when a hash spans two users, and a hash
	// legitimately spans two users whenever one withdraws to another's deposit address (three such
	// hashes already exist on this database). It had exactly one caller — this dedup — and it was
	// wrong for it. A dead accessor that answers a nearby question with the wrong row is not neutral;
	// it is the next person's bug, pre-loaded.
	ExistsByTxHashAndUser(ctx context.Context, txHash, userID string) (bool, error)
	ListPending(ctx context.Context) ([]domain.Transaction, error)
	UpdateConfirmations(ctx context.Context, txHash string, blockNumber int64, confirmations int) error
}

// ─── BlockchainScanner ────────────────────────────────────────────────────────

type BlockchainScanner struct {
	blockchain *BlockchainService
	logger     *zap.Logger
	stopChan   chan struct{}
}

func NewBlockchainScanner(blockchain *BlockchainService, logger *zap.Logger) *BlockchainScanner {
	return &BlockchainScanner{blockchain: blockchain, logger: logger, stopChan: make(chan struct{})}
}

func (s *BlockchainScanner) Start(ctx context.Context) {
	s.logger.Info("blockchain scanner started")
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.stopChan:
			return
		case <-ticker.C:
			block, err := s.blockchain.GetLatestBlock(ctx)
			if err != nil {
				s.logger.Error("failed to get latest block", zap.Error(err))
				continue
			}
			s.logger.Debug("scanned block", zap.Uint64("number", block.Number), zap.Int("txs", block.TxCount))
		}
	}
}

func (s *BlockchainScanner) Stop() { close(s.stopChan) }

// ─── PendingTXChecker ─────────────────────────────────────────────────────────

type PendingTXChecker struct {
	txRepo     ExtendedTxRepository
	blockchain *BlockchainService
	logger     *zap.Logger
	stopChan   chan struct{}
}

func NewPendingTXChecker(txService *TransactionService, blockchain *BlockchainService, logger *zap.Logger) *PendingTXChecker {
	return &PendingTXChecker{blockchain: blockchain, logger: logger, stopChan: make(chan struct{})}
}

func (s *PendingTXChecker) WithTxRepo(repo ExtendedTxRepository) { s.txRepo = repo }

func (s *PendingTXChecker) Start(ctx context.Context) {
	s.logger.Info("pending tx checker started")
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.stopChan:
			return
		case <-ticker.C:
			if s.txRepo != nil {
				s.checkPending(ctx)
			}
		}
	}
}

func (s *PendingTXChecker) Stop() { close(s.stopChan) }

// checkPending resolves broadcast transactions still sitting at status='pending'.
//
// (It used to say "the transactions THIS service created". That stopped being true in Phase 3: the
// webapp's /api/withdraw now writes its own 'pending' row — the reservation that closes #11 — before
// it ever calls this service. Resolving those here is correct and wanted: a withdrawal whose broadcast
// reply was lost is held as 'pending' with its hash, and this loop is what asks the chain who was
// right. But the sentence had to go, because "we made all of these" was the premise for assuming every
// row here has a hash.)
//
// ⚠️ Do NOT widen ListPending to include 'confirming'. Those rows belong to .NET's payout reconciler,
// and the split is not cosmetic: 'confirming' payouts have a paired lottery_winners / prize_claims /
// fee_claims row that only .NET knows how to finalize. If this loop got there first it would flip
// transactions to 'completed' while paid_at stayed null forever — the winner would read as unpaid with
// the money already gone, which is worse than the bug the reconciler exists to fix.
func (s *PendingTXChecker) checkPending(ctx context.Context) {
	txs, err := s.txRepo.ListPending(ctx)
	if err != nil {
		s.logger.Error("list pending failed", zap.Error(err))
		return
	}
	for _, tx := range txs {
		// No hash means nothing has been broadcast under this row — a withdrawal that has won its
		// reservation but not yet reached the signer. There is no question to put to the chain, and
		// asking it with an empty id spends a call to be told "not mined", every tick, per row.
		if tx.TxHash == "" {
			continue
		}
		outcome, err := s.blockchain.GetTransactionOutcome(ctx, tx.TxHash)
		if err != nil {
			continue // chain unreachable — say nothing, try again next tick
		}
		switch outcome {
		case TxSuccess:
			_ = s.txRepo.UpdateStatus(ctx, tx.ID.String(), "completed")
			s.logger.Info("tx confirmed", zap.String("hash", tx.TxHash))
		case TxReverted:
			// Terminal, and it used to be invisible: the old check only measured block depth, so a
			// reverted transfer sat in a block, counted as deep, and got booked 'completed' — money
			// recorded as delivered that never left. It cannot succeed later, so close it as failed
			// and let the retry paths mint a NEW transaction.
			_ = s.txRepo.UpdateStatus(ctx, tx.ID.String(), "failed")
			s.logger.Error("tx reverted on-chain — marked failed, funds did NOT move",
				zap.String("hash", tx.TxHash), zap.String("id", tx.ID.String()))
		case TxPending:
			// not mined yet — leave it for the next tick
		}
	}
}

// ─── NativeDepositMonitor ─────────────────────────────────────────────────────
//
// The USDT AddressMonitor used to live here. It was retired by the native-coin-only pivot (P5): its
// Start was commented out of WorkerManager, so it was constructed on every boot and never run. It
// has been deleted rather than fixed, because it carried its own copy of every bug Phase 2 exists to
// close — the same in-memory watermark, the same unconditional advance past a failed scan — and dead
// code that looks maintained is an invitation to re-enable it or to "fix" it twice. TRC-20
// settlement is gone end-to-end; restoring it means restoring it deliberately, not un-commenting a
// line. The USDT plumbing in pkg/tron outlives it and is Phase 4's to triage.
// Native-coin-only: users deposit the chain's NATIVE coin (TRX) directly, so incoming native transfers to a
// user's deposit address must be credited as deposits. Internal inflows — prizes and fees paid from lottery
// wallets — are ALREADY recorded in `transactions` with their on-chain hash and the RECIPIENT's user_id by
// the backend (DrawService), so the (tx_hash + user) dedup skips them; only genuine external deposits are
// recorded here.
//
// (This used to also name "gas subsidies from the gas wallet". The gas wallet is retired — Phase 3 removed
// it from payouts, Phase 6 removed it entirely, and TicketPaymentHandler states plainly that no external
// gas subsidy is sent any more. The sentence survived a rewrite by being copied; naming an inflow class
// that cannot occur invites someone to reintroduce it believing the dedup already covers them.)
//
// Phase 2 (findings #15, #16, #25) rebuilt this monitor around one question: **did we actually look?**
// The old pass answered "did the loop finish?" instead — it skipped an address whose scan had errored
// and then advanced the watermark over it anyway, so a single TronGrid 429 dropped that address's whole
// window forever. That is the same mistake as #17, where Go answered `200 {balance: 0}` for a read that
// never happened: an error reported as a result. The rules that follow all fall out of taking the
// question literally.

// DepositCursorStore persists the per-address scan watermark. Deposits are the one thing here that a
// restart must not forget: everything else this service does can be re-derived from the chain, but "how
// far have we already credited?" cannot.
type DepositCursorStore interface {
	LoadCursors(ctx context.Context, network string) (map[string]int64, error)
	SaveCursor(ctx context.Context, address, network string, lastBlockTime int64) error
}

const (
	// depositScanInterval is how often every active address is polled.
	depositScanInterval = 15 * time.Second

	// depositInitialLookback bounds the FIRST scan of an address we have no cursor for. It exists
	// only to stop a brand-new deployment from reaching into arbitrary history; from the first
	// saved cursor onward it is never consulted again, which is what actually retires #25's
	// one-hour cliff. It is deliberately not a "catch up" window: retroactively crediting old
	// deposits is a deliberate operation, not a side effect of a deploy.
	depositInitialLookback = time.Hour
)

type NativeDepositMonitor struct {
	blockchain *BlockchainService
	walletRepo ExtendedWalletRepository
	txRepo     ExtendedTxRepository
	cursors    DepositCursorStore
	logger     *zap.Logger
	stopChan   chan struct{}

	// nowMs is the local clock, injectable so tests can exercise the one place it is still read: the
	// seed floor for an address we have never scanned. Everything else here is measured in block time.
	// The seed floor is exactly where #25 hid — a rolling window looks identical to a fixed one unless
	// a test can move the clock between two ticks — so the clock has to be reachable from a test or
	// that bug is untestable by construction.
	nowMs func() int64
}

func NewNativeDepositMonitor(blockchain *BlockchainService, logger *zap.Logger) *NativeDepositMonitor {
	return &NativeDepositMonitor{
		blockchain: blockchain,
		logger:     logger,
		stopChan:   make(chan struct{}),
		nowMs:      func() int64 { return time.Now().UnixMilli() },
	}
}

func (s *NativeDepositMonitor) WithRepositories(walletRepo ExtendedWalletRepository, txRepo ExtendedTxRepository) *NativeDepositMonitor {
	s.walletRepo = walletRepo
	s.txRepo = txRepo
	return s
}

func (s *NativeDepositMonitor) WithCursorStore(cursors DepositCursorStore) *NativeDepositMonitor {
	s.cursors = cursors
	return s
}

func (s *NativeDepositMonitor) Start(ctx context.Context) {
	s.logger.Info("native deposit monitor started")
	ticker := time.NewTicker(depositScanInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.stopChan:
			return
		case <-ticker.C:
			if s.walletRepo != nil && s.txRepo != nil && s.cursors != nil {
				s.scan(ctx)
			}
		}
	}
}

func (s *NativeDepositMonitor) Stop() { close(s.stopChan) }

func (s *NativeDepositMonitor) scan(ctx context.Context) {
	addresses, err := s.walletRepo.ListActiveDepositAddresses(ctx)
	if err != nil {
		// Previously this shared an `err != nil || len(addresses) == 0` return with the empty case,
		// which quietly turned "the database did not answer" into "there is nothing to scan".
		s.logger.Error("deposit scan: cannot list addresses — skipping tick", zap.Error(err))
		return
	}
	if len(addresses) == 0 {
		return
	}

	network := networkEnum(s.blockchain.cfg.Tron.Network)
	cursors, err := s.cursors.LoadCursors(ctx, network)
	if err != nil {
		// Without the cursors we do not know what has already been credited. Scanning anyway would
		// mean inventing a watermark, and every wrong guess is either a skipped deposit or a wave of
		// rejected re-inserts. Waiting 15 seconds costs nothing; guessing costs someone's money.
		s.logger.Error("deposit scan: cannot load cursors — skipping tick",
			zap.String("network", network), zap.Error(err))
		return
	}

	seedFloor := s.nowMs() - depositInitialLookback.Milliseconds()
	for _, addr := range addresses {
		cursor, seeded := cursors[addr]
		if !seeded {
			cursor = seedFloor
		}
		next, scanned := s.scanAddress(ctx, addr, network, cursor)
		if !scanned {
			// #15: the scan did not happen, so nothing was learned and the cursor stays exactly
			// where it was. This address is retried on the next tick instead of being skipped for
			// good.
			continue
		}
		// An unseeded address gets its row written on the FIRST successful scan even when it had
		// nothing to credit — `next == cursor == seedFloor` and we still write it.
		//
		// This is not bookkeeping tidiness, it is the actual fix for #25. `next` only advances over a
		// CREDITED deposit, so an address that has never received one would never get a row, and
		// `seedFloor` would be recomputed from the clock on every single tick — a permanent ROLLING
		// one-hour window wearing a persistence fix's clothes. A new user's first deposit, made during
		// an outage longer than an hour, would still be dropped forever: #25 exactly, on the most
		// common case there is. Adversarial review found this; the tests could not, because the cursor
		// fake did not round-trip.
		//
		// Writing the floor down says "this is where we started looking", which is a claim we can
		// honestly make. It is the only value here not derived from a block, and it is written once.
		if !seeded || next > cursor {
			if err := s.cursors.SaveCursor(ctx, addr, network, next); err != nil {
				// The deposits are already in the books — the unique index means the next pass
				// re-reads them and moves on. Losing the cursor write costs a repeated scan, never a
				// lost or doubled credit.
				s.logger.Warn("deposit scan: cursor not saved — window will be re-scanned",
					zap.String("address", addr), zap.Int64("block_time", next), zap.Error(err))
			}
		}
	}
}

// scanAddress credits every new incoming transfer to one address and returns the block time the
// cursor may safely advance to.
//
// scanned=false means the chain never answered: the caller must leave the cursor alone.
//
// The invariant it maintains: **"the cursor is at T" means every transfer up to T has been read, and
// every deposit among them is in the books.** Two things buy that. The read runs FORWARD from the
// cursor (oldest first), so a full page truncates the NEWEST end — the part we have not reached yet —
// instead of the oldest, which is the part a cursor is about to step over. And the cursor is capped
// below the oldest transfer this pass could not account for, so a later success cannot carry it over
// an earlier failure and bury it.
func (s *NativeDepositMonitor) scanAddress(ctx context.Context, addr, network string, cursor int64) (int64, bool) {
	page, err := s.blockchain.GetTRXTransfersSince(ctx, addr, cursor)
	if err != nil {
		s.logger.Warn("deposit scan failed — cursor held, window will be retried",
			zap.String("address", addr), zap.Error(err))
		return 0, false
	}
	if page.Full {
		// Not a hazard any more, just slow going: the page starts AT the cursor, so a full one means
		// this address has more than a page of history to work through. The cursor advances to the end
		// of what was read and the next tick picks up exactly where this one stopped. Logged because a
		// backlog is worth knowing about, not because anything is at risk.
		s.logger.Info("deposit scan: full page — more history to read, continuing next tick",
			zap.String("address", addr), zap.Int("rows", page.RawCount))
	}

	next := cursor
	oldestUnaccounted := int64(math.MaxInt64)
	for _, tx := range page.Transfers {
		if tx.Type != "in" || tx.AmountSun <= 0 {
			continue
		}
		// The chain's verdict, when it gave one. Only an explicit non-SUCCESS is skipped: demanding
		// ContractRet == "SUCCESS" would mean that a node which stopped populating `ret` silently
		// halts every deposit on the platform. Fail-closed on money is right; fail-closed on a field
		// we merely hope is present is an outage.
		if tx.ContractRet != "" && tx.ContractRet != "SUCCESS" {
			s.logger.Info("deposit skipped — chain reports the transfer failed",
				zap.String("address", addr), zap.String("tx_hash", tx.TxHash),
				zap.String("contract_ret", tx.ContractRet))
			continue
		}
		if !s.record(ctx, addr, network, tx) {
			if tx.BlockTime < oldestUnaccounted {
				oldestUnaccounted = tx.BlockTime
			}
		}
	}

	// Advance to the end of what was READ, not to the last thing credited. Every row in this page has
	// been looked at — including the ones that were never transfers at all — and nothing is owed on
	// them. Using the newest credited deposit instead would stall an address whose page holds only
	// contract calls: the same page would be re-fetched every 15 seconds, forever, making no progress.
	if page.MaxBlockTime > next {
		next = page.MaxBlockTime
	}
	// Never advance past a transfer we could not account for, even if newer ones succeeded.
	if oldestUnaccounted != math.MaxInt64 && next >= oldestUnaccounted {
		next = oldestUnaccounted - 1
	}
	if next < cursor {
		next = cursor
	}
	return next, true
}

// record credits one incoming transfer and reports whether it is ACCOUNTED FOR — that is, whether the
// cursor may move past it. Accounted for is a wider claim than "this pass inserted a row": a deposit
// already in the books is equally settled, and the caller only needs to know that nothing is owed.
//
// Every false return means "we do not know", and holds the cursor so the transfer is looked at again.
// That asymmetry is deliberate — a held cursor costs a repeated read, a wrongly advanced one costs a
// deposit that no scan will ever revisit.
func (s *NativeDepositMonitor) record(ctx context.Context, addr, network string, tx TRXTransaction) bool {
	wallet, err := s.walletRepo.GetByDepositAddress(ctx, addr)
	if err != nil {
		// "We could not ask who owns this address" is not "nobody owns it". The old code collapsed
		// the two into one `err != nil || wallet == nil` return and dropped the transfer.
		s.logger.Warn("deposit: wallet lookup failed — cursor held",
			zap.String("address", addr), zap.String("tx_hash", tx.TxHash), zap.Error(err))
		return false
	}
	if wallet == nil || wallet.ID == (uuid.UUID{}) || wallet.UserID == "" {
		// The address came from the wallets table moments ago, so this is a real inconsistency (or a
		// wallet deactivated mid-pass), not an ordinary miss. Hold the cursor: if the wallet is truly
		// gone the address drops out of the next pass anyway, and if it is malformed we would rather
		// keep saying so than credit nobody in silence.
		s.logger.Warn("deposit: address has no usable wallet — cursor held",
			zap.String("address", addr), zap.String("tx_hash", tx.TxHash))
		return false
	}

	// Dedup by (tx_hash + user): an external deposit already credited by an earlier pass, OR an
	// internal inflow (prize/fee/gas-subsidy) the backend already wrote with this hash → already
	// accounted for. Only a first-seen external deposit falls through.
	//
	// The error is no longer discarded. `existing, _ := ...` treated a failed read as "never seen",
	// which is the same class of bug as #15 itself — and here it would have sent a duplicate insert
	// at the database on every tick.
	exists, err := s.txRepo.ExistsByTxHashAndUser(ctx, tx.TxHash, wallet.UserID)
	if err != nil {
		s.logger.Warn("deposit: dedup check failed — cursor held",
			zap.String("address", addr), zap.String("tx_hash", tx.TxHash), zap.Error(err))
		return false
	}
	if exists {
		return true // already in the books; nothing owed, cursor may pass
	}

	const nativeSymbol = "TRX" // this monitor is bound to the TRON blockchain service
	newTx := &domain.Transaction{
		ID:            uuid.New(),
		UserID:        wallet.UserID,
		WalletID:      wallet.ID,
		TxType:        "deposit",
		Status:        "completed",
		Amount:        tx.AmountSun,
		Fee:           0,
		Currency:      nativeSymbol,
		Network:       network,
		FromAddress:   tx.From,
		ToAddress:     addr,
		TxHash:        tx.TxHash,
		BlockNumber:   tx.BlockNumber,
		Confirmations: 1,
		Note:          fmt.Sprintf("%s deposit %.6f", nativeSymbol, float64(tx.AmountSun)/1_000_000),
	}
	if err := s.txRepo.Create(ctx, newTx); err != nil {
		// The dedup above lost a race, or two passes overlapped: the row is there, written by
		// somebody. The database just told us the deposit is accounted for — that is an answer, not
		// a failure. Reading it as a failure would pin this address's cursor to this transfer and
		// retry the same rejected insert every 15 seconds, forever.
		if errors.Is(err, domain.ErrDuplicateTransaction) {
			return true
		}
		s.logger.Error("create native deposit tx failed — cursor held",
			zap.Error(err), zap.String("tx_hash", tx.TxHash), zap.String("address", addr))
		return false
	}
	s.logger.Info("native deposit recorded",
		zap.String("address", addr),
		zap.String("tx_hash", tx.TxHash),
		zap.Int64("amount_sun", tx.AmountSun),
		zap.Int64("block_number", tx.BlockNumber),
		zap.String("user_id", wallet.UserID),
	)
	// notification handled by the Supabase trigger
	return true
}

// ─── WorkerManager ────────────────────────────────────────────────────────────

type WorkerManager struct {
	scanner        *BlockchainScanner
	pendingChecker *PendingTXChecker
	nativeMonitor  *NativeDepositMonitor
	logger         *zap.Logger
}

func NewWorkerManager(blockchain *BlockchainService, txService *TransactionService, logger *zap.Logger) *WorkerManager {
	return &WorkerManager{
		scanner:        NewBlockchainScanner(blockchain, logger),
		pendingChecker: NewPendingTXChecker(txService, blockchain, logger),
		nativeMonitor:  NewNativeDepositMonitor(blockchain, logger),
		logger:         logger,
	}
}

// WithDepositMonitorRepos wires the stores the deposit monitor needs. The cursor store is required:
// without it the monitor will not run at all (see Start), because a deposit scanner that cannot
// remember how far it has read is the bug Phase 2 exists to fix, not a degraded mode worth having.
func (m *WorkerManager) WithDepositMonitorRepos(walletRepo ExtendedWalletRepository, txRepo ExtendedTxRepository, cursors DepositCursorStore) *WorkerManager {
	m.nativeMonitor.WithRepositories(walletRepo, txRepo)
	m.nativeMonitor.WithCursorStore(cursors)
	m.pendingChecker.WithTxRepo(txRepo)
	return m
}

func (m *WorkerManager) Start(ctx context.Context) {
	m.logger.Info("starting all workers")
	go m.scanner.Start(ctx)
	go m.pendingChecker.Start(ctx)
	go m.nativeMonitor.Start(ctx)
}

func (m *WorkerManager) Stop() {
	m.scanner.Stop()
	m.pendingChecker.Stop()
	m.nativeMonitor.Stop()
}
