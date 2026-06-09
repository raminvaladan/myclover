package handlers

import (
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/yourusername/crypto-wallet-service/internal/service"
	"go.uber.org/zap"
)

type CheckBalanceRequest struct {
	WalletAddress string  `json:"wallet_address" binding:"required"`
	RequiredUSDT  float64 `json:"required_usdt" binding:"required,gt=0"`
}

type TransferUSDTRequest struct {
	FromWalletID      string  `json:"from_wallet_id" binding:"required"`
	FromWalletAddress string  `json:"from_wallet_address" binding:"required"`
	ToAddress         string  `json:"to_address" binding:"required"`
	AmountUSDT        float64 `json:"amount_usdt" binding:"required,gt=0"`
}

// HandleCheckBalance POST /api/v1/transfer/check-balance
func (h *AuthHandler) HandleCheckBalance(c *gin.Context) {
	var req CheckBalanceRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	result, err := h.transferService.CheckBalance(c.Request.Context(), req.WalletAddress, req.RequiredUSDT)
	if err != nil {
		h.logger.Error("check balance failed", zap.Error(err))
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, result)
}

// HandleTransferTRX POST /api/v1/transfer/trx
func (h *AuthHandler) HandleTransferTRX(c *gin.Context) {
	var req struct {
		FromWalletID      string `json:"from_wallet_id" binding:"required"`
		FromWalletAddress string `json:"from_wallet_address" binding:"required"`
		ToAddress         string `json:"to_address" binding:"required"`
		AmountSun         int64  `json:"amount_sun" binding:"required,gt=0"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	result, err := h.transferService.TransferTRX(c.Request.Context(), &service.TransferTRXRequest{
		FromWalletID:      req.FromWalletID,
		FromWalletAddress: req.FromWalletAddress,
		ToAddress:         req.ToAddress,
		AmountSun:         req.AmountSun,
	})
	if err != nil {
		h.logger.Error("TRX transfer failed", zap.Error(err))
		if h.notifSvc != nil {
			h.notifSvc.AdminAlert(c.Request.Context(), "warn", "onchain",
				"On-chain TRX transfer failed",
				fmt.Sprintf("A TRX (gas) transfer to %s could not be sent: %v", req.ToAddress, err),
				"onchain_trx_transfer_failed",
				map[string]any{"to": req.ToAddress, "amount_sun": req.AmountSun, "error": err.Error()})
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

	result, err := h.transferService.TransferUSDT(c.Request.Context(), &service.TransferRequest{
		FromWalletID:      req.FromWalletID,
		FromWalletAddress: req.FromWalletAddress,
		ToAddress:         req.ToAddress,
		AmountUSDT:        req.AmountUSDT,
	})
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
