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

	// ── the recipient is a real address on THIS chain (#19) ──
	// `binding:"required"` was the only thing this string ever had to pass, and it only asks whether the
	// field is non-empty. What happens next is per-family and none of it is recoverable: TRON's
	// Base58Check checksum went unread, so a mistyped-but-well-shaped address was a real address nobody
	// holds the key to; EVM's common.HexToAddress does not parse at all — it coerces "hello" to
	// 0x000…000 and sends the coin there, leaving a genuine hash and a successful-looking ledger row.
	// The adapters check again at the point of signing; this is the cheap refusal, before we spend a
	// node call or touch a key.
	if err := h.validateRecipient(adapter, routed, req.ToAddress); err != nil {
		h.logger.Warn("refused a transfer to an address that is not valid on this network",
			zap.String("to", req.ToAddress), zap.String("network", req.Network), zap.Error(err))
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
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
		var amb *tron.AmbiguousBroadcastError
		ambiguous := errors.As(err, &amb) && amb.TxID != ""

		// An AMBIGUOUS broadcast is not a failure — we simply did not hear back, and the transfer may be
		// propagating. Reporting it as failed is what makes a caller re-pay a prize that did land. The
		// hash is known (it is fixed at signing), so answer 202 with it: the caller records the payout as
		// UNCONFIRMED exactly like a normal 200, and the reconciler asks the chain who was right. The
		// only difference from 200 is the alert and the `ambiguous` flag.
		//
		// Only for callers that asked for it (see AcceptUnconfirmed) — a 2xx is an instruction to book the
		// side effect, and most callers here would book it on coin that may not exist.
		if ambiguous && req.AcceptUnconfirmed {
			h.logger.Warn("native transfer broadcast ambiguous — reporting unconfirmed, NOT failed",
				zap.String("tx_hash", amb.TxID), zap.String("to", req.ToAddress), zap.Error(err))
			h.alertAmbiguous(c, req.ToAddress, amb.TxID, amount, err,
				"It is recorded as unconfirmed and will be resolved against the chain — no money is re-sent.")
			c.JSON(http.StatusAccepted, gin.H{
				"tx_hash": amb.TxID, "amount_sun": amount, "amount_trx": float64(amount) / 1_000_000,
				"from": req.FromWalletAddress, "to": req.ToAddress,
				"ambiguous": true, "error": err.Error(),
			})
			return
		}

		// Caller did not opt in, so this is NOT a success — but it is still not a *failure*, and the
		// difference is what the caller does next. Say so explicitly: an ambiguous 500 carries
		// `ambiguous: true` + the hash, so a caller that would otherwise undo its reservation (deleting the
		// buyer's tickets while their coin sat in the lottery wallet) can hold instead and reconcile.
		// Keeping this silent is what made "we did not hear back" and "the node refused it" the same
		// answer at the HTTP boundary — .NET literally could not tell them apart.
		if ambiguous {
			h.logger.Error("native transfer broadcast ambiguous and caller did not opt in — reporting 500 WITH the hash",
				zap.String("tx_hash", amb.TxID), zap.String("to", req.ToAddress), zap.Error(err))
			h.alertAmbiguous(c, req.ToAddress, amb.TxID, amount, err,
				"The caller does not accept unconfirmed transfers, so it was told the transfer is unresolved (not failed). Check this hash on-chain before assuming nothing moved.")
			c.JSON(http.StatusInternalServerError, gin.H{
				"error": err.Error(), "ambiguous": true, "tx_hash": amb.TxID,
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

// HandleEstimateFee GET /api/v1/transfer/estimate-fee?from=&to=&network= — what a transfer will
// actually cost the sender, and why.
//
// The withdraw dialog used to print a hardcoded "≈ 1.5 TRX". Measured on Nile, the real answer is 0,
// 0.268 or 1.1 TRX depending on two facts only the chain knows: has the sender any bandwidth left, and
// does the recipient already exist. See pkg/tron/fee.go for the measurements each branch is pinned to.
//
// TRON only. The arithmetic is TRON's bandwidth model, and it does not carry to EVM's gas or Solana's
// lamports-per-signature — so this refuses another family rather than quoting it a number from the
// wrong chain. Dormant chains never reach it (resolveAdapter answers 400 first), and this is the guard
// for the day one wakes up.
func (h *AuthHandler) HandleEstimateFee(c *gin.Context) {
	from, to := c.Query("from"), c.Query("to")
	if from == "" || to == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "from and to are required"})
		return
	}

	adapter, routed, aerr := h.resolveAdapter(c.Query("network"))
	if aerr != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": aerr.Error()})
		return
	}
	if routed && adapter.Family() != chain.FamilyTron {
		c.JSON(http.StatusNotImplemented, gin.H{
			"error": fmt.Sprintf("fee estimation is TRON-only; %s is a %s chain and its fees are not bandwidth", adapter.Network(), adapter.Family()),
		})
		return
	}
	if err := h.validateRecipient(adapter, routed, to); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	est, err := h.blockchain.EstimateTransferFee(c.Request.Context(), from, to)
	if err != nil {
		// We could not ask, so we do not know — and a quote we cannot stand behind is worse than none.
		// The caller shows its own conservative ceiling rather than a number we invented (P0.7: "we
		// couldn't ask" is not an answer).
		h.logger.Warn("fee estimate unavailable", zap.String("from", from), zap.String("to", to), zap.Error(err))
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, est)
}

// validateRecipient asks the network's own adapter whether an address is real (#19).
//
// When the registry is not wired the handler falls back to the direct TRON path, so the check falls
// back with it — the fallback must not be the hole. Fail-closed either way: an unroutable network never
// reaches here (resolveAdapter has already answered 400), so the only two worlds are "an adapter to
// ask" and "TRON".
func (h *AuthHandler) validateRecipient(adapter chain.Adapter, routed bool, toAddress string) error {
	if routed {
		return adapter.ValidateAddress(toAddress)
	}
	if _, err := tron.DecodeTronAddress(toAddress); err != nil {
		return fmt.Errorf("not a valid TRON address: %w", err)
	}
	return nil
}

// alertAmbiguous raises the admin alert for a transfer whose outcome we could not learn. Dedup-keyed on
// the hash: one alert per unresolved transfer, not one per retry.
func (h *AuthHandler) alertAmbiguous(c *gin.Context, to, txID string, amount int64, err error, whatHappensNext string) {
	if h.notifSvc == nil {
		return
	}
	h.notifSvc.AdminAlert(c.Request.Context(), "warn", "onchain",
		"On-chain transfer outcome unknown",
		fmt.Sprintf("A native transfer to %s was signed as tx %s but the broadcast reply was lost, so it may or may not have been sent. %s", to, txID, whatHappensNext),
		"onchain_trx_broadcast_ambiguous_"+txID,
		map[string]any{"to": to, "amount_smallest": amount, "tx_hash": txID, "error": err.Error()})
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
