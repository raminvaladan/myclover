package handlers

import (
	"fmt"
	"math/big"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/yourusername/crypto-wallet-service/internal/chain"
	"github.com/yourusername/crypto-wallet-service/internal/service"
	"go.uber.org/zap"
)

type CheckBalanceRequest struct {
	WalletAddress string  `json:"wallet_address" binding:"required"`
	RequiredUSDT  float64 `json:"required_usdt" binding:"required,gt=0"`
	Network       string  `json:"network"` // chains.code; "" → the bound/default network
	Token         string  `json:"token"`   // stablecoin symbol (USDT/USDC); "" → the network default
}

type TransferUSDTRequest struct {
	FromWalletID      string  `json:"from_wallet_id" binding:"required"`
	FromWalletAddress string  `json:"from_wallet_address" binding:"required"`
	ToAddress         string  `json:"to_address" binding:"required"`
	AmountUSDT        float64 `json:"amount_usdt" binding:"required,gt=0"`
	Network           string  `json:"network"` // chains.code; "" → the bound/default network
	Token             string  `json:"token"`   // stablecoin symbol; "" → the network default (USDT)
}

// resolveAdapter picks the chain adapter for a network code. An empty code → the bound/default network.
// Returns (nil, false) when the registry isn't wired (caller falls back to the direct TRON path) and an
// error only when a NON-empty network is not supported. For TRON the adapter delegates to the same
// services the direct path uses, so behavior is unchanged.
func (h *AuthHandler) resolveAdapter(network string) (chain.Adapter, bool, error) {
	if h.registry == nil {
		return nil, false, nil
	}
	adapter, ok := h.registry.Get(network)
	if !ok {
		if network != "" {
			return nil, false, fmt.Errorf("network not supported: %s", network)
		}
		return nil, false, nil
	}
	return adapter, true, nil
}

// HandleCheckBalance POST /api/v1/transfer/check-balance
func (h *AuthHandler) HandleCheckBalance(c *gin.Context) {
	var req CheckBalanceRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	adapter, routed, aerr := h.resolveAdapter(req.Network)
	if aerr != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": aerr.Error()})
		return
	}

	var result *service.BalanceCheckResult
	var err error
	if routed {
		result, err = adapter.CheckBalance(c.Request.Context(), req.WalletAddress, req.RequiredUSDT, req.Token)
	} else {
		result, err = h.transferService.CheckBalance(c.Request.Context(), req.WalletAddress, req.RequiredUSDT)
	}
	if err != nil {
		h.logger.Error("check balance failed", zap.Error(err))
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, result)
}

// HandleTransferTRX POST /api/v1/transfer/trx — sends the network's NATIVE coin (TRX on TRON, BNB/ETH/POL
// on EVM). Under native-coin-only this is BOTH the gas-funding leg and the value-settlement leg. The amount
// is the native amount in the chain's smallest unit (sun / wei), taken from `amount_smallest` (a base-10
// big-integer string, preferred + overflow-safe) or the legacy int64 `amount_sun`.
func (h *AuthHandler) HandleTransferTRX(c *gin.Context) {
	var req struct {
		FromWalletID      string `json:"from_wallet_id" binding:"required"`
		FromWalletAddress string `json:"from_wallet_address" binding:"required"`
		ToAddress         string `json:"to_address" binding:"required"`
		AmountSun         int64  `json:"amount_sun"`      // legacy native amount (smallest-unit int64)
		AmountSmallest    string `json:"amount_smallest"` // preferred native amount (smallest-unit big-int string)
		Network           string `json:"network"`         // chains.code; "" → the bound/default network
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Resolve the native amount. amount_smallest wins when present; it is overflow-safe on the wire.
	// TransferNative/TransferTRX sign an int64 amount today (TRON = 6dp, always fits int64), so a value
	// that exceeds int64 is rejected FAIL-CLOSED rather than silently truncated — that guards an
	// 18-decimal chain from mis-scaling if one is enabled before the int64→big.Int signing rework.
	amount := req.AmountSun
	if req.AmountSmallest != "" {
		bi, ok := new(big.Int).SetString(req.AmountSmallest, 10)
		if !ok {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid amount_smallest"})
			return
		}
		if bi.Sign() <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "amount_smallest must be positive"})
			return
		}
		if !bi.IsInt64() {
			c.JSON(http.StatusBadRequest, gin.H{"error": "amount_smallest exceeds int64 (18-decimal chains are not yet supported)"})
			return
		}
		amount = bi.Int64()
	}
	if amount <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "amount required (amount_smallest or amount_sun)"})
		return
	}

	adapter, routed, aerr := h.resolveAdapter(req.Network)
	if aerr != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": aerr.Error()})
		return
	}

	var result *service.TransferTRXResult
	var err error
	if routed {
		var txHash string
		txHash, err = adapter.TransferNative(c.Request.Context(), req.FromWalletID, req.FromWalletAddress, req.ToAddress, amount)
		if err == nil {
			result = &service.TransferTRXResult{
				TxHash: txHash, AmountSun: amount, AmountTRX: float64(amount) / 1_000_000,
				From: req.FromWalletAddress, To: req.ToAddress,
			}
		}
	} else {
		result, err = h.transferService.TransferTRX(c.Request.Context(), &service.TransferTRXRequest{
			FromWalletID:      req.FromWalletID,
			FromWalletAddress: req.FromWalletAddress,
			ToAddress:         req.ToAddress,
			AmountSun:         amount,
		})
	}
	if err != nil {
		h.logger.Error("native transfer failed", zap.Error(err))
		if h.notifSvc != nil {
			h.notifSvc.AdminAlert(c.Request.Context(), "warn", "onchain",
				"On-chain native transfer failed",
				fmt.Sprintf("A native transfer to %s could not be sent: %v", req.ToAddress, err),
				"onchain_trx_transfer_failed",
				map[string]any{"to": req.ToAddress, "amount_smallest": amount, "error": err.Error()})
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, result)
}

// HandleTransferUSDT POST /api/v1/transfer/usdt
// این endpoint هم برای withdrawal کاربر هست هم برای خرید تیکت و پرداخت جوایز
// X-User-ID header — اگه موجود بود → withdrawal notification
func (h *AuthHandler) HandleTransferUSDT(c *gin.Context) {
	var req TransferUSDTRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	adapter, routed, aerr := h.resolveAdapter(req.Network)
	if aerr != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": aerr.Error()})
		return
	}

	var result *service.TransferResult
	var err error
	if routed {
		var txHash string
		txHash, err = adapter.TransferToken(c.Request.Context(), req.FromWalletID, req.FromWalletAddress, req.ToAddress, req.AmountUSDT, req.Token)
		if err == nil {
			result = &service.TransferResult{
				TxHash: txHash, AmountUSDT: req.AmountUSDT, From: req.FromWalletAddress, To: req.ToAddress,
			}
		}
	} else {
		result, err = h.transferService.TransferUSDT(c.Request.Context(), &service.TransferRequest{
			FromWalletID:      req.FromWalletID,
			FromWalletAddress: req.FromWalletAddress,
			ToAddress:         req.ToAddress,
			AmountUSDT:        req.AmountUSDT,
		})
	}
	if err != nil {
		h.logger.Error("transfer failed",
			zap.String("from", req.FromWalletAddress),
			zap.String("to", req.ToAddress),
			zap.Float64("amount", req.AmountUSDT),
			zap.Error(err),
		)
		// Admin alert. A USDT transfer carrying X-User-ID is a user withdrawal (a user's
		// money did not go out → crit); without it, it is an internal transfer (prize /
		// sweep) whose per-event alert the backend already raises, so coalesce a coarse one.
		if h.notifSvc != nil {
			if uid := getUserID(c); uid != "" {
				h.notifSvc.AdminAlert(c.Request.Context(), "crit", "withdrawal",
					"User withdrawal failed on-chain",
					fmt.Sprintf("A withdrawal of %.2f USDT to %s could not be sent: %v", req.AmountUSDT, req.ToAddress, err),
					"withdrawal_failed_"+uid,
					map[string]any{"user_id": uid, "to": req.ToAddress, "amount_usdt": req.AmountUSDT, "error": err.Error()})
			} else {
				h.notifSvc.AdminAlert(c.Request.Context(), "warn", "onchain",
					"On-chain USDT transfer failed",
					fmt.Sprintf("An internal USDT transfer to %s could not be sent: %v", req.ToAddress, err),
					"onchain_usdt_transfer_failed",
					map[string]any{"to": req.ToAddress, "amount_usdt": req.AmountUSDT, "error": err.Error()})
			}
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	// ── Withdrawal notification
	// فقط وقتی X-User-ID هست یعنی یه کاربر واقعی داره withdraw میکنه
	// (نه internal transfers مثل prize payout یا TRX fee)
	userID := getUserID(c)
	if userID != "" && h.notifSvc != nil {
		h.notifSvc.NotifyWithdrawal(
			c.Request.Context(),
			userID,
			req.AmountUSDT,
			req.ToAddress,
			result.TxHash,
		)
	}

	c.JSON(http.StatusOK, result)
}
