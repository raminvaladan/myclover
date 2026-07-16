package service

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/yourusername/crypto-wallet-service/internal/domain"
	"github.com/yourusername/crypto-wallet-service/pkg/tron"
	"go.uber.org/zap"
)

type ExtendedWalletRepository interface {
	WalletRepository
	GetByDepositAddress(ctx context.Context, address string) (*domain.Wallet, error)
	ListActiveDepositAddresses(ctx context.Context) ([]string, error)
}

type ExtendedTxRepository interface {
	TransactionRepository
	GetByTxHash(ctx context.Context, txHash string) (*domain.Transaction, error)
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

// checkPending resolves the transactions THIS service created (status='pending').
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

// ─── AddressMonitor (RETIRED — USDT) ──────────────────────────────────────────
// DEPRECATED (native-coin-only, P5): this monitor polls incoming TRC-20 USDT transfers and records them as
// currency='USDT' deposits. Under native-coin-only it is UNWIRED — WorkerManager.Start no longer launches
// it (NativeDepositMonitor credits native TRX deposits instead). Retained as reference for the token model;
// do not re-enable without restoring token settlement end-to-end.

type AddressMonitor struct {
	blockchain  *BlockchainService
	walletRepo  ExtendedWalletRepository
	txRepo      ExtendedTxRepository
	notifSvc    *NotificationService
	logger      *zap.Logger
	stopChan    chan struct{}
	lastChecked int64
}

func NewAddressMonitor(blockchain *BlockchainService, logger *zap.Logger) *AddressMonitor {
	return &AddressMonitor{
		blockchain:  blockchain,
		logger:      logger,
		stopChan:    make(chan struct{}),
		lastChecked: time.Now().UnixMilli() - 3_600_000,
	}
}

func (s *AddressMonitor) WithRepositories(walletRepo ExtendedWalletRepository, txRepo ExtendedTxRepository) *AddressMonitor {
	s.walletRepo = walletRepo
	s.txRepo = txRepo
	return s
}

func (s *AddressMonitor) WithNotificationService(notifSvc *NotificationService) *AddressMonitor {
	s.notifSvc = notifSvc
	return s
}

func (s *AddressMonitor) Start(ctx context.Context) {
	s.logger.Info("address monitor started")
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.stopChan:
			return
		case <-ticker.C:
			if s.walletRepo != nil {
				s.monitorAddresses(ctx)
			}
		}
	}
}

func (s *AddressMonitor) Stop() { close(s.stopChan) }

func (s *AddressMonitor) monitorAddresses(ctx context.Context) {
	addresses, err := s.walletRepo.ListActiveDepositAddresses(ctx)
	if err != nil || len(addresses) == 0 {
		return
	}
	since := s.lastChecked
	now := time.Now().UnixMilli()
	for _, addr := range addresses {
		transfers, err := s.blockchain.GetIncomingUSDTTransfers(ctx, addr, since)
		if err != nil {
			s.logger.Warn("get transfers failed", zap.String("address", addr), zap.Error(err))
			continue
		}
		for _, tr := range transfers {
			s.processTransfer(ctx, addr, tr)
		}
	}
	s.lastChecked = now
}

func (s *AddressMonitor) processTransfer(ctx context.Context, addr string, tr tron.TRC20Transfer) {
	// wallet گیرنده رو پیدا کن
	wallet, err := s.walletRepo.GetByDepositAddress(ctx, addr)
	if err != nil || wallet == nil {
		s.logger.Warn("wallet not found for address", zap.String("address", addr))
		return
	}

	// wallet_id باید valid uuid باشه
	if wallet.ID == (uuid.UUID{}) {
		s.logger.Warn("wallet has zero uuid, skipping", zap.String("address", addr))
		return
	}

	// user_id نباید خالی باشه
	if wallet.UserID == "" {
		s.logger.Warn("wallet has empty user_id, skipping", zap.String("address", addr))
		return
	}

	// duplicate check — اگه همین tx_hash برای همین user قبلاً ثبت شده → skip
	existing, _ := s.txRepo.GetByTxHash(ctx, tr.TransactionID)
	if existing != nil && existing.UserID == wallet.UserID {
		return
	}

	amountSun, err := strconv.ParseInt(tr.Value, 10, 64)
	if err != nil {
		s.logger.Warn("parse value failed", zap.String("value", tr.Value))
		return
	}
	amountUSDT := float64(amountSun) / 1_000_000

	// تشخیص نوع: همه transfers به user wallet → deposit
	// prize فقط از NestJS/draw service با lottery_id ثبت میشه
	txType := "deposit"
	txNote := fmt.Sprintf("USDT deposit %.2f", amountUSDT)

	newTx := &domain.Transaction{
		ID:            uuid.New(),
		UserID:        wallet.UserID,
		WalletID:      wallet.ID,
		TxType:        txType,
		Status:        "completed",
		Amount:        amountSun,
		Fee:           0,
		Currency:      "USDT",
		Network:       networkEnum(s.blockchain.cfg.Tron.Network),
		FromAddress:   tr.From,
		ToAddress:     addr,
		TxHash:        tr.TransactionID,
		BlockNumber:   0,
		Confirmations: 1,
		Note:          txNote,
	}

	if err := s.txRepo.Create(ctx, newTx); err != nil {
		s.logger.Error("create deposit tx failed",
			zap.Error(err),
			zap.String("tx_hash", tr.TransactionID),
			zap.String("address", addr),
		)
		return
	}

	s.logger.Info("deposit recorded",
		zap.String("address", addr),
		zap.String("tx_hash", tr.TransactionID),
		zap.Float64("usdt", amountUSDT),
		zap.String("user_id", wallet.UserID),
	)
	// notification از Supabase trigger handle میشه
}

// ─── NativeDepositMonitor ─────────────────────────────────────────────────────
// Native-coin-only: users deposit the chain's NATIVE coin (TRX) directly, so incoming native transfers to a
// user's deposit address must be credited as deposits. Internal inflows — prizes/fees paid from lottery
// wallets, and gas subsidies from the gas wallet — are ALREADY recorded in `transactions` with their
// on-chain hash by the backend, so the (tx_hash + user) dedup skips them; only genuine external deposits
// are recorded here. Runs alongside the (now-dormant) USDT AddressMonitor.

type NativeDepositMonitor struct {
	blockchain  *BlockchainService
	walletRepo  ExtendedWalletRepository
	txRepo      ExtendedTxRepository
	logger      *zap.Logger
	stopChan    chan struct{}
	lastChecked int64
}

func NewNativeDepositMonitor(blockchain *BlockchainService, logger *zap.Logger) *NativeDepositMonitor {
	return &NativeDepositMonitor{
		blockchain:  blockchain,
		logger:      logger,
		stopChan:    make(chan struct{}),
		lastChecked: time.Now().UnixMilli() - 3_600_000,
	}
}

func (s *NativeDepositMonitor) WithRepositories(walletRepo ExtendedWalletRepository, txRepo ExtendedTxRepository) *NativeDepositMonitor {
	s.walletRepo = walletRepo
	s.txRepo = txRepo
	return s
}

func (s *NativeDepositMonitor) Start(ctx context.Context) {
	s.logger.Info("native deposit monitor started")
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.stopChan:
			return
		case <-ticker.C:
			if s.walletRepo != nil && s.txRepo != nil {
				s.scan(ctx)
			}
		}
	}
}

func (s *NativeDepositMonitor) Stop() { close(s.stopChan) }

func (s *NativeDepositMonitor) scan(ctx context.Context) {
	addresses, err := s.walletRepo.ListActiveDepositAddresses(ctx)
	if err != nil || len(addresses) == 0 {
		return
	}
	since := s.lastChecked
	now := time.Now().UnixMilli()
	for _, addr := range addresses {
		txs, err := s.blockchain.GetTRXTransactions(ctx, addr)
		if err != nil {
			s.logger.Warn("native deposit scan failed", zap.String("address", addr), zap.Error(err))
			continue
		}
		for _, tx := range txs {
			// Only incoming native transfers newer than the last scan; the TransferContract 'in' rows
			// GetTRXTransactions already filters to.
			if tx.Type != "in" || tx.Timestamp <= since || tx.AmountSun <= 0 {
				continue
			}
			s.record(ctx, addr, tx)
		}
	}
	s.lastChecked = now
}

func (s *NativeDepositMonitor) record(ctx context.Context, addr string, tx TRXTransaction) {
	wallet, err := s.walletRepo.GetByDepositAddress(ctx, addr)
	if err != nil || wallet == nil || wallet.ID == (uuid.UUID{}) || wallet.UserID == "" {
		return
	}
	// Dedup by (tx_hash + user): an external deposit already recorded on an earlier scan, OR an internal
	// inflow (prize/fee/gas-subsidy) the backend already wrote with this hash → skip. Only a first-seen
	// external deposit falls through and is credited.
	existing, _ := s.txRepo.GetByTxHash(ctx, tx.TxHash)
	if existing != nil && existing.UserID == wallet.UserID {
		return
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
		Network:       networkEnum(s.blockchain.cfg.Tron.Network),
		FromAddress:   tx.From,
		ToAddress:     addr,
		TxHash:        tx.TxHash,
		BlockNumber:   0,
		Confirmations: 1,
		Note:          fmt.Sprintf("%s deposit %.6f", nativeSymbol, float64(tx.AmountSun)/1_000_000),
	}
	if err := s.txRepo.Create(ctx, newTx); err != nil {
		s.logger.Error("create native deposit tx failed",
			zap.Error(err), zap.String("tx_hash", tx.TxHash), zap.String("address", addr))
		return
	}
	s.logger.Info("native deposit recorded",
		zap.String("address", addr),
		zap.String("tx_hash", tx.TxHash),
		zap.Int64("amount_sun", tx.AmountSun),
		zap.String("user_id", wallet.UserID),
	)
	// notification handled by the Supabase trigger
}

// ─── WorkerManager ────────────────────────────────────────────────────────────

type WorkerManager struct {
	scanner        *BlockchainScanner
	pendingChecker *PendingTXChecker
	addressMonitor *AddressMonitor
	nativeMonitor  *NativeDepositMonitor
	logger         *zap.Logger
}

func NewWorkerManager(blockchain *BlockchainService, txService *TransactionService, logger *zap.Logger) *WorkerManager {
	return &WorkerManager{
		scanner:        NewBlockchainScanner(blockchain, logger),
		pendingChecker: NewPendingTXChecker(txService, blockchain, logger),
		addressMonitor: NewAddressMonitor(blockchain, logger),
		nativeMonitor:  NewNativeDepositMonitor(blockchain, logger),
		logger:         logger,
	}
}

func (m *WorkerManager) WithAddressMonitorRepos(walletRepo ExtendedWalletRepository, txRepo ExtendedTxRepository) *WorkerManager {
	m.addressMonitor.WithRepositories(walletRepo, txRepo)
	m.nativeMonitor.WithRepositories(walletRepo, txRepo)
	m.pendingChecker.WithTxRepo(txRepo)
	return m
}

func (m *WorkerManager) WithNotificationService(notifSvc *NotificationService) *WorkerManager {
	m.addressMonitor.WithNotificationService(notifSvc)
	return m
}

func (m *WorkerManager) Start(ctx context.Context) {
	m.logger.Info("starting all workers")
	go m.scanner.Start(ctx)
	go m.pendingChecker.Start(ctx)
	// Native-coin-only (P5): the USDT AddressMonitor is RETIRED and intentionally NOT started. Users now
	// deposit the chain's native coin (TRX), credited by nativeMonitor below. Running the USDT monitor would
	// record phantom currency='USDT' deposits for any stray TRC-20 transfer — balances the native-only
	// system can't spend. The struct is kept constructed for reference only. See docs/native-coin-plan.md.
	// go m.addressMonitor.Start(ctx)
	go m.nativeMonitor.Start(ctx)
}

func (m *WorkerManager) Stop() {
	m.scanner.Stop()
	m.pendingChecker.Stop()
	m.addressMonitor.Stop()
	m.nativeMonitor.Stop()
}
