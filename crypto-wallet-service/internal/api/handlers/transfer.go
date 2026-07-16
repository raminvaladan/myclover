package handlers

import (
	"errors"
	"fmt"
	"math/big"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/yourusername/crypto-wallet-service/internal/chain"
	"github.com/yourusername/crypto-wallet-service/internal/service"
	"github.com/yourusername/crypto-wallet-service/pkg/tron"
	"go.uber.org/zap"
)

type CheckBalanceRequest struct {
	WalletAddress string  `json:"wallet_address" binding:"required"`
	RequiredUSDT  float64 `json:"required_usdt" binding:"required,gt=0"`
	Network       string  `json:"network"` // chains.code; "" → the bound/default network
	Token         string  `json:"token"`   // stablecoin symbol (USDT/USDC); "" → the network default
}

// DEPRECATED (native-coin-only, P5): the request body for the retired /transfer/usdt route.
// HandleTransferUSDT now returns 410 Gone without binding this, so it is unused; kept as reference for the
// token model only. Native settlement uses the /transfer/trx body (amount_smallest).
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
		// AcceptUnconfirmed opts in to the 202 "outcome unknown, here is the hash" answer. OFF by default,
		// and that default is the safety property: /transfer/trx is shared by callers that book their side
		// effect the moment this returns 2xx (a ticket is minted and the prize pool credited; a refund is
		// booked paid; a plan is granted). Handing THOSE a 202 would let a transfer that never landed mint
		// a free ticket and inflate the pool with coin that does not exist. Only a caller that records the
		// hash as UNCONFIRMED and reconciles it against the chain may set this.
		AcceptUnconfirmed bool `json:"accept_unconfirmed"`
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
		// An AMBIGUOUS broadcast is not a failure — we simply did not hear back, and the transfer may be
		// propagating. Reporting it as failed is what makes a caller re-pay a prize that did land. The
		// hash is known (it is fixed at signing), so answer 202 with it: the caller records the payout as
		// UNCONFIRMED exactly like a normal 200, and the reconciler asks the chain who was right. The
		// only difference from 200 is the alert and the `ambiguous` flag.
		//
		// Only for callers that asked for it (see AcceptUnconfirmed). For everyone else this stays a 500 —
		// today's behaviour, and still wrong in the same old way (they may re-pay), but that is a known
		// separate problem in those flows, not one to hand them silently along with a 2xx.
		var amb *tron.AmbiguousBroadcastError
		if req.AcceptUnconfirmed && errors.As(err, &amb) && amb.TxID != "" {
			h.logger.Warn("native transfer broadcast ambiguous — reporting unconfirmed, NOT failed",
				zap.String("tx_hash", amb.TxID), zap.String("to", req.ToAddress), zap.Error(err))
			if h.notifSvc != nil {
				h.notifSvc.AdminAlert(c.Request.Context(), "warn", "onchain",
					"On-chain transfer outcome unknown",
					fmt.Sprintf("A native transfer to %s was signed as tx %s but the broadcast reply was lost, so it may or may not have been sent. It is recorded as unconfirmed and will be resolved against the chain — no money is re-sent.", req.ToAddress, amb.TxID),
					"onchain_trx_broadcast_ambiguous",
					map[string]any{"to": req.ToAddress, "amount_smallest": amount, "tx_hash": amb.TxID, "error": err.Error()})
			}
			c.JSON(http.StatusAccepted, gin.H{
				"tx_hash": amb.TxID, "amount_sun": amount, "amount_trx": float64(amount) / 1_000_000,
				"from": req.FromWalletAddress, "to": req.ToAddress,
				"ambiguous": true, "error": err.Error(),
			})
			return
		}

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

// HandleTransactionOutcome GET /api/v1/tx-outcome/:hash?network= — the CHAIN's verdict on a
// broadcast transaction: "pending" (not final yet, or dropped — indistinguishable from the hash alone),
// "success" (in a block, deep enough, no failure reported) or "reverted" (in a block and failed — the
// money did NOT move, and this hash never will).
//
// This exists so .NET can resolve its own payout rows: .NET owns lottery_winners / prize_claims /
// fee_claims, Go owns the chain. Without it, a payout could only be recorded at broadcast time — which
// is what let a dropped transfer be booked as money delivered.
func (h *AuthHandler) HandleTransactionOutcome(c *gin.Context) {
	txHash := c.Param("hash")
	if txHash == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "tx hash required"})
		return
	}

	adapter, routed, aerr := h.resolveAdapter(c.Query("network"))
	if aerr != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": aerr.Error()})
		return
	}

	var outcome service.TxOutcome
	var err error
	if routed {
		outcome, err = adapter.TransactionOutcome(c.Request.Context(), txHash)
	} else {
		outcome, err = h.blockchain.GetTransactionOutcome(c.Request.Context(), txHash)
	}
	if err != nil {
		// The chain is unreachable — we do NOT know. Say so with a 503 rather than guessing "pending",
		// which the caller would read as a real verdict and eventually escalate on.
		h.logger.Warn("tx outcome unavailable", zap.String("tx_hash", txHash), zap.Error(err))
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"tx_hash": txHash, "outcome": string(outcome)})
}

// HandleTransferUSDT POST /api/v1/transfer/usdt — RETIRED under native-coin-only.
// Token (USDT/USDC) settlement has been removed: every money path (ticket purchase, prize payout, fee
// sweep, withdrawal) now settles the chain's NATIVE coin via /transfer/trx (amount_smallest). The route
// is kept registered ONLY so any stale caller gets an explicit, loud failure instead of silently moving
// USDT. When Pro returns with a native pricing model, its payment must call /transfer/trx.
func (h *AuthHandler) HandleTransferUSDT(c *gin.Context) {
	h.logger.Error("blocked call to retired /transfer/usdt — native-coin-only requires /transfer/trx",
		zap.String("path", c.FullPath()))
	c.JSON(http.StatusGone, gin.H{
		"error": "USDT/token transfers are disabled (native-coin-only). Use /transfer/trx with amount_smallest.",
	})
}
