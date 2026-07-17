package tron

import (
	"context"
	"fmt"
)

// ── What a TRX transfer actually costs ───────────────────────────────────────
//
// The withdraw dialog used to show a hardcoded "≈ 1.5 TRX". It is never 1.5. Measured on Nile
// 2026-07-17 across three real transfers, every one of them a plain TransferContract:
//
//	prize payout   → no `fee` field at all, receipt.net_usage = 268   ⇒ 0 TRX      (free bandwidth)
//	withdrawal     → fee = 268_000, receipt.net_fee = 268_000         ⇒ 0.268 TRX  (bandwidth burned)
//	withdrawal     → fee = 1_100_000, receipt.net_fee = 100_000       ⇒ 1.1 TRX    (recipient did not exist)
//
// So the real answer is 0, 0.268 or 1.1 — and which one depends on two facts the chain will tell us:
// does the SENDER have bandwidth left, and does the RECIPIENT already exist. 1.5 was a ceiling wearing
// an estimate's clothes: high enough to never under-promise, and wrong every single time.
//
// The arithmetic is the chain's own, not ours (getchainparameters, Nile 2026-07-17):
//
//	getTransactionFee                      = 1000    sun per bandwidth byte
//	getCreateNewAccountFeeInSystemContract = 1000000  (1 TRX to bring an address into existence)
//	getCreateAccountFee                    = 100000   (0.1 TRX, the creation's own bandwidth charge)
//
// Both observed fees fall straight out of it: 268 × 1000 = 268_000 ✓, and 1_000_000 + 100_000 =
// 1_100_000 ✓. The parameters are read from the chain rather than pinned here, because they are
// governance-tunable and a hardcoded copy is exactly the kind of number that goes stale unnoticed.

// transferBandwidthBytes is what a plain TransferContract consumes.
//
// Measured, not guessed: net_usage = 268 on a free payout and net_fee = 268_000 (= 268 × 1000 sun) on a
// burned one, from two independent transfers. It shifts by a byte or two with the amount's varint
// length; at 1000 sun/byte that is a thousandth of a TRX and not worth a round trip to find out.
const transferBandwidthBytes int64 = 268

// FeeEstimate is what a transfer will cost the sender, and why — the "why" is the point. A bare number
// cannot tell a user whether they are about to pay 1 TRX because their recipient is a brand-new address,
// which is the one case where the fee is worth explaining rather than just displaying.
type FeeEstimate struct {
	FeeSun          int64 `json:"fee_sun"`
	CreatesAccount  bool  `json:"creates_account"`  // the recipient does not exist yet: +1 TRX, the chain's price
	BurnsBandwidth  bool  `json:"burns_bandwidth"`  // the sender is out of free bandwidth, so it pays in TRX
	BandwidthNeeded int64 `json:"bandwidth_needed"`
	BandwidthFree   int64 `json:"bandwidth_free"`
}

// chainFeeParams are the governance-set prices this estimate is built from.
type chainFeeParams struct {
	sunPerBandwidthByte int64
	createAccountInSys  int64
	createAccountFee    int64
}

// accountResource is /wallet/getaccountresource. An account that has never existed answers `{}` with
// HTTP 200 — so every field is zero, which is the truth for it: no bandwidth.
type accountResource struct {
	FreeNetLimit int64 `json:"freeNetLimit"`
	FreeNetUsed  int64 `json:"freeNetUsed"`
	NetLimit     int64 `json:"NetLimit"`
	NetUsed      int64 `json:"NetUsed"`
}

// EstimateTransferFee reports what sending `amountSun` from `from` to `to` will cost the sender.
//
// It is an estimate and says so: bandwidth is consumed by every other transaction the wallet makes, so a
// number correct now can be wrong a second later. What it is NOT is a guess — each branch below was
// measured against a real transfer on Nile (see the file header).
func (c *Client) EstimateTransferFee(ctx context.Context, from, to string, amountSun int64) (*FeeEstimate, error) {
	if _, err := DecodeTronAddress(from); err != nil {
		return nil, fmt.Errorf("sender address: %w", err)
	}
	if _, err := DecodeTronAddress(to); err != nil {
		return nil, fmt.Errorf("recipient address: %w", err)
	}

	params, err := c.chainFeeParams(ctx)
	if err != nil {
		return nil, fmt.Errorf("chain fee parameters: %w", err)
	}

	est := &FeeEstimate{BandwidthNeeded: transferBandwidthBytes}

	// ── does the recipient exist? ──
	// 🩸 A never-created account answers `{}` at HTTP 200 — NOT an error, NOT a 404 (probed). So an
	// empty body is a RESULT ("this address does not exist yet"), and reading it as a failure would be
	// this project's oldest bug in a new place. The distinction is load-bearing here: it is the whole
	// difference between a 0.268 TRX transfer and a 1.1 TRX one.
	exists, err := c.accountExists(ctx, to)
	if err != nil {
		return nil, fmt.Errorf("look up recipient: %w", err)
	}
	if !exists {
		// The chain charges to bring an address into existence, and it is not optional or avoidable.
		est.CreatesAccount = true
		est.FeeSun = params.createAccountInSys + params.createAccountFee
		return est, nil
	}

	// ── has the sender any bandwidth left? ──
	var res accountResource
	if err := c.post(ctx, "/wallet/getaccountresource", map[string]any{"address": from, "visible": true}, &res); err != nil {
		return nil, fmt.Errorf("read sender bandwidth: %w", err)
	}
	// Free daily allowance plus anything staking earned. Both can be absent (`{}` → zero), which is
	// correct: no account, no bandwidth, so it burns.
	free := (res.FreeNetLimit - res.FreeNetUsed) + (res.NetLimit - res.NetUsed)
	if free < 0 {
		free = 0
	}
	est.BandwidthFree = free

	if free >= transferBandwidthBytes {
		est.FeeSun = 0 // paid in bandwidth, which is free and regenerates daily
		return est, nil
	}
	est.BurnsBandwidth = true
	est.FeeSun = transferBandwidthBytes * params.sunPerBandwidthByte
	return est, nil
}

// accountExists asks whether an address has ever been created on chain.
func (c *Client) accountExists(ctx context.Context, addr string) (bool, error) {
	var acct map[string]any
	if err := c.post(ctx, "/wallet/getaccount", map[string]any{"address": addr, "visible": true}, &acct); err != nil {
		return false, err
	}
	// `{}` means it does not exist. A real account always carries at least its own address back.
	_, hasAddress := acct["address"]
	return hasAddress, nil
}

// chainFeeParams reads the governance-set prices. Cached for the process's life: these move by an
// on-chain vote, not by the minute, and an estimate is not worth three round trips.
func (c *Client) chainFeeParams(ctx context.Context) (*chainFeeParams, error) {
	c.feeParamsOnce.Lock()
	defer c.feeParamsOnce.Unlock()
	if c.feeParams != nil {
		return c.feeParams, nil
	}

	var resp struct {
		ChainParameter []struct {
			Key   string `json:"key"`
			Value int64  `json:"value"`
		} `json:"chainParameter"`
	}
	if err := c.get(ctx, "/wallet/getchainparameters", &resp); err != nil {
		return nil, err
	}
	p := &chainFeeParams{}
	for _, kv := range resp.ChainParameter {
		switch kv.Key {
		case "getTransactionFee":
			p.sunPerBandwidthByte = kv.Value
		case "getCreateNewAccountFeeInSystemContract":
			p.createAccountInSys = kv.Value
		case "getCreateAccountFee":
			p.createAccountFee = kv.Value
		}
	}
	// Refuse to invent a price. A zero here would quietly report every transfer as free, which is the
	// most reassuring possible lie — and "we could not ask" is not an answer (P0.7).
	if p.sunPerBandwidthByte <= 0 || p.createAccountInSys <= 0 || p.createAccountFee <= 0 {
		return nil, fmt.Errorf("chain did not report its fee parameters (bandwidth=%d createInSys=%d createFee=%d)",
			p.sunPerBandwidthByte, p.createAccountInSys, p.createAccountFee)
	}
	c.feeParams = p
	return p, nil
}
