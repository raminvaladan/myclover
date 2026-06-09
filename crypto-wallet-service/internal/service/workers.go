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

func (s *PendingTXChecker) checkPending(ctx context.Context) {
	txs, err := s.txRepo.ListPending(ctx)
	if err != nil {
		s.logger.Error("list pending failed", zap.Error(err))
		return
	}
	for _, tx := range txs {
		confirmed, err := s.blockchain.IsTransactionConfirmed(ctx, tx.TxHash)
		if err != nil {
			continue
		}
		if confirmed {
			_ = s.txRepo.UpdateStatus(ctx, tx.ID.String(), "completed")
			s.logger.Info("tx confirmed", zap.String("hash", tx.TxHash))
		}
	}
}

// ─── AddressMonitor ───────────────────────────────────────────────────────────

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

// ─── WorkerManager ────────────────────────────────────────────────────────────

type WorkerManager struct {
	scanner        *BlockchainScanner
	pendingChecker *PendingTXChecker
	addressMonitor *AddressMonitor
	logger         *zap.Logger
}

func NewWorkerManager(blockchain *BlockchainService, txService *TransactionService, logger *zap.Logger) *WorkerManager {
	return &WorkerManager{
		scanner:        NewBlockchainScanner(blockchain, logger),
		pendingChecker: NewPendingTXChecker(txService, blockchain, logger),
		addressMonitor: NewAddressMonitor(blockchain, logger),
		logger:         logger,
	}
}

func (m *WorkerManager) WithAddressMonitorRepos(walletRepo ExtendedWalletRepository, txRepo ExtendedTxRepository) *WorkerManager {
	m.addressMonitor.WithRepositories(walletRepo, txRepo)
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
	go m.addressMonitor.Start(ctx)
}

func (m *WorkerManager) Stop() {
	m.scanner.Stop()
	m.pendingChecker.Stop()
	m.addressMonitor.Stop()
}
