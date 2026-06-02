package handlers

import (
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
