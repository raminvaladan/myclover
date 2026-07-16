package handlers

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/yourusername/crypto-wallet-service/internal/chain"
	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/internal/service"
	"go.uber.org/zap"
)

type AuthHandler struct {
	cfg             *config.Config
	walletService   *service.WalletService
	txService       *service.TransactionService
	blockchain      *service.BlockchainService
	transferService *service.TransferService
	notifSvc        *service.NotificationService
	registry        *chain.Registry
	logger          *zap.Logger
}

func NewAuthHandler(
	cfg *config.Config,
	walletSvc *service.WalletService,
	txSvc *service.TransactionService,
	blockchainSvc *service.BlockchainService,
	logger *zap.Logger,
) *AuthHandler {
	return &AuthHandler{
		cfg:             cfg,
		walletService:   walletSvc,
		txService:       txSvc,
		blockchain:      blockchainSvc,
		transferService: service.NewTransferService(walletSvc, blockchainSvc, logger),
		logger:          logger,
	}
}

func (h *AuthHandler) WithNotificationService(notifSvc *service.NotificationService) *AuthHandler {
	h.notifSvc = notifSvc
	return h
}

// WithChainRegistry wires the multi-chain adapter registry used to route wallet creation (and, as more
// networks come online, balance/transfer) by the request's network.
func (h *AuthHandler) WithChainRegistry(reg *chain.Registry) *AuthHandler {
	h.registry = reg
	return h
}

func getUserID(c *gin.Context) string {
	if id := c.GetString("userID"); id != "" {
		return id
	}
	return c.GetHeader("X-User-ID")
}

// ─── Wallet ───────────────────────────────────────────────────────────────────

type CreateWalletRequest struct {
	CoinType uint32 `json:"coin_type"`
	Network  string `json:"network"` // chains.code (e.g. "tron_nile"); "" → the service's bound network
}

func (h *AuthHandler) CreateWallet(c *gin.Context) {
	entityType := c.GetHeader("X-Entity-Type") // "lottery" یا خالی (= user)
	entityID := getUserID(c)

	if entityID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "X-User-ID header required"})
		return
	}

	var req CreateWalletRequest
	_ = c.ShouldBindJSON(&req)
	if req.CoinType == 0 {
		req.CoinType = service.CoinTypeTRON
	}

	var wallet interface{}
	var err error

	// Route to the chain adapter for the requested network (empty → the bound/default network). Falls
	// back to the TRON services directly if the registry isn't wired.
	if h.registry != nil {
		adapter, ok := h.registry.Get(req.Network)
		if !ok {
			c.JSON(http.StatusBadRequest, gin.H{"error": "network not supported: " + req.Network})
			return
		}
		if entityType == "lottery" {
			wallet, err = adapter.GenerateLotteryWallet(c.Request.Context(), entityID)
		} else {
			wallet, err = adapter.CreateWallet(c.Request.Context(), entityID)
		}
	} else if entityType == "lottery" {
		// lottery wallet — بدون ذخیره در wallets table (foreign key مشکل داره)
		wallet, err = h.walletService.GenerateLotteryWallet(c.Request.Context(), entityID, req.Network)
	} else {
		// user wallet — معمولی
		wallet, err = h.walletService.CreateWallet(c.Request.Context(), entityID, req.CoinType, req.Network)
	}

	if err != nil {
		h.logger.Error("CreateWallet failed", zap.Error(err))
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusCreated, wallet)
}

func (h *AuthHandler) ImportWallet(c *gin.Context) {
	userID := getUserID(c)
	if userID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "X-User-ID header required"})
		return
	}
	var req struct {
		Mnemonic string `json:"mnemonic" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	wallet, err := h.walletService.ImportWallet(c.Request.Context(), userID, req.Mnemonic)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusCreated, wallet)
}

func (h *AuthHandler) ListWallets(c *gin.Context) {
	userID := getUserID(c)
	wallets, err := h.walletService.GetWalletsByUser(c.Request.Context(), userID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"wallets": wallets})
}

func (h *AuthHandler) GetWalletBalance(c *gin.Context) {
	walletID := c.Param("id")
	balance, err := h.walletService.GetWalletBalance(c.Request.Context(), walletID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"wallet_id": walletID, "balance_usdt": balance})
}

func (h *AuthHandler) GetAddressBalance(c *gin.Context) {
	address := c.Param("address")
	if address == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "address required"})
		return
	}
	// network/token via query string (both optional): empty network → the bound/default network,
	// empty token → the network's default stablecoin (USDT). Multi-chain callers pass ?network=&token=.
	network := c.Query("network")
	tokenSym := c.Query("token")

	// Route through the chain adapter for the requested network. A read failure is reported as a failure:
	// answering 200 {balance: 0} when the chain never answered is a lie every caller believes, and the
	// callers who care (the delete gate, the withdraw balance check) are built to handle a non-2xx.
	//
	// A failed adapter must NOT fall through to the direct path below: that path is the fallback for
	// "registry not wired", not for "the chain did not answer" — using it here would answer a question
	// about a Solana address with a TRON balance.
	if h.registry != nil {
		adapter, ok := h.registry.Get(network)
		if !ok {
			if network != "" {
				c.JSON(http.StatusBadRequest, gin.H{"error": "network not supported: " + network})
				return
			}
			// network == "" and no default adapter → the direct TRON path below.
		} else {
			bal, err := adapter.Balance(c.Request.Context(), address, tokenSym)
			if err != nil {
				h.logger.Error("balance read failed — reporting the failure, not a zero",
					zap.String("network", network), zap.String("address", address), zap.Error(err))
				c.JSON(http.StatusBadGateway, gin.H{"error": "cannot read balance from chain"})
				return
			}
			c.JSON(http.StatusOK, gin.H{
				"address": address,
				// Generalized (multi-chain / multi-token) shape.
				"token_balance":   bal.Token,
				"token_symbol":    bal.TokenSymbol,
				"native_balance":  bal.Native,
				"native_symbol":   bal.NativeSymbol,
				"native_smallest": bal.NativeSmallest,
				// Back-compat TRON keys (token→usdt, native→trx) — existing callers still read these.
				"usdt_balance": bal.Token,
				"trx_balance":  bal.Native,
				"trx_sun":      bal.NativeSmallest,
			})
			return
		}
	}

	// Fallback: direct TRON path (registry not wired). Native-coin-only — the native coin IS the
	// balance that matters, so report it under the back-compat usdt_balance key too (never a dead
	// USDT figure), matching TronAdapter.Balance above.
	trxSun, err := h.blockchain.GetTRXBalance(c.Request.Context(), address)
	if err != nil {
		h.logger.Error("TRX balance read failed — reporting the failure, not a zero",
			zap.String("address", address), zap.Error(err))
		c.JSON(http.StatusBadGateway, gin.H{"error": "cannot read balance from chain"})
		return
	}
	native := float64(trxSun) / 1_000_000
	c.JSON(http.StatusOK, gin.H{
		"address":      address,
		"usdt_balance": native,
		"trx_balance":  native,
		"trx_sun":      trxSun,
	})
}

func (h *AuthHandler) GetAddressTRXTransactions(c *gin.Context) {
	address := c.Param("address")
	if address == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "address required"})
		return
	}
	txs, err := h.blockchain.GetTRXTransactions(c.Request.Context(), address)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": txs, "address": address})
}

// ─── Transaction ──────────────────────────────────────────────────────────────

func (h *AuthHandler) CreateTransaction(c *gin.Context) {
	var req struct {
		WalletID   string  `json:"wallet_id"  binding:"required"`
		ToAddress  string  `json:"to_address" binding:"required"`
		AmountUSDT float64 `json:"amount"     binding:"required"`
		FeeUSDT    float64 `json:"fee"`
		Note       string  `json:"note"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	walletID, err := uuid.Parse(req.WalletID)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid wallet_id"})
		return
	}
	tx, err := h.txService.CreateUnsignedTransaction(c.Request.Context(), &service.CreateTransactionRequest{
		WalletID:   walletID,
		UserID:     getUserID(c),
		ToAddress:  req.ToAddress,
		AmountUSDT: req.AmountUSDT,
		FeeUSDT:    req.FeeUSDT,
		Note:       req.Note,
	})
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusCreated, tx)
}

func (h *AuthHandler) GetTransaction(c *gin.Context) {
	txID := c.Param("id")
	tx, err := h.txService.GetTransactionStatus(c.Request.Context(), txID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, tx)
}

// ─── Health ───────────────────────────────────────────────────────────────────

func (h *AuthHandler) Health(c *gin.Context) {
	block, err := h.blockchain.GetLatestBlock(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"status": "degraded", "error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"status":       "ok",
		"block_number": strconv.FormatUint(block.Number, 10),
		"network":      h.cfg.Tron.Network,
	})
}
