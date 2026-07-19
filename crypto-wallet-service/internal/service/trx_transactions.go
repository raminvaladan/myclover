package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
)

// TRXTransaction یه تراکنش TRX
type TRXTransaction struct {
	TxHash    string  `json:"tx_hash"`
	Type      string  `json:"type"` // "in" یا "out"
	Amount    float64 `json:"amount_trx"`
	AmountSun int64   `json:"amount_sun"`
	From      string  `json:"from"`
	To        string  `json:"to"`

	// BlockTime is when the CHAIN accepted this transaction (TronGrid's `block_timestamp`, ms) — not
	// `raw_data.timestamp`, which is the clock of whichever machine signed it.
	//
	// Finding #16: the deposit monitor ordered by one of these and filtered by the other, so a
	// depositor whose wallet clock ran slow produced a transaction that looked older than the scan
	// watermark and was never credited. Any comparison against a watermark must use this field.
	//
	// The reason is not that the two are usually far apart — on honest traffic the gap is just
	// signing→inclusion latency, a few seconds (measured on live Nile: ~1–3 s typically, but 96 s has
	// been observed, so even the honest gap is not tightly bounded). The reason is that
	// raw_data.timestamp is a number the SENDER chooses. It is not a slow clock, it is an unverified
	// claim, and it can be any value at all: nothing on chain checks it. Do not calibrate slack
	// against the observed gap — there is no bound to calibrate against.
	BlockTime   int64 `json:"timestamp"`
	BlockNumber int64 `json:"block_number"`

	// ContractRet is the chain's verdict as reported in `ret[0].contractRet` ("SUCCESS", "REVERT",
	// …). Reported rather than acted on here: this function says what the chain says, and callers
	// that move money decide what to do about it — the same split as GetTransactionOutcome (P0.5a).
	// Empty means the node did not tell us.
	ContractRet string `json:"contract_ret"`
}

// TRXPage is one response from the account-transactions endpoint, with the bookkeeping a scanner needs
// and a plain reader does not.
//
// Transfers is the filtered view (TransferContract only). RawCount and MaxBlockTime describe the
// UNFILTERED response, and the difference matters: an address can receive 200 contract calls and one
// transfer, and a caller that measures truncation with len(Transfers) would see "1 row, plenty of
// room" while the page was in fact full and older rows were cut off. Ask the page how much it read,
// not how much survived the filter.
type TRXPage struct {
	Transfers    []TRXTransaction
	RawCount     int   // rows in the response before filtering
	MaxBlockTime int64 // newest block time among the RAW rows; 0 if the page was empty
	Full         bool  // RawCount hit the page limit — there may be more beyond it
}

// trxPageLimit is TronGrid's maximum page size for /v1/accounts/{addr}/transactions. Verified against
// Nile on 2026-07-17: limit=200 → 200 OK, limit=201 → 400 "A valid limit by parameter is required."
const trxPageLimit = 200

// base58Alphabet الفبای base58 برای TRON
const base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"

// tronHexToBase58 آدرس hex TRON رو به base58 تبدیل میکنه
// مثلاً 41fb459f74c2fc84d813be5c44f7dfb3b85d01773c → TYsp1h1Wda...
func tronHexToBase58(hexAddr string) string {
	hexAddr = strings.TrimPrefix(hexAddr, "0x")
	b, err := hex.DecodeString(hexAddr)
	if err != nil || len(b) != 21 {
		return hexAddr
	}

	// double sha256 checksum
	h1 := sha256.Sum256(b)
	h2 := sha256.Sum256(h1[:])
	full := append(b, h2[:4]...)

	// base58 encode
	n := new([25]byte)
	copy(n[:], full)

	// شمارش leading zeros
	leading := 0
	for _, byt := range full {
		if byt != 0 {
			break
		}
		leading++
	}

	// تبدیل به big integer و encode
	result := encodeBase58(full)
	prefix := strings.Repeat("1", leading)
	return prefix + result
}

func encodeBase58(b []byte) string {
	// استفاده از big number arithmetic
	digits := []int{0}
	for _, byt := range b {
		carry := int(byt)
		for i := range digits {
			carry += digits[i] << 8
			digits[i] = carry % 58
			carry /= 58
		}
		for carry > 0 {
			digits = append(digits, carry%58)
			carry /= 58
		}
	}

	// reverse و map به alphabet
	result := make([]byte, len(digits))
	for i, d := range digits {
		result[len(digits)-1-i] = base58Alphabet[d]
	}
	return string(result)
}

// GetTRXTransactions returns the most recent transfers for an address, newest first — the read behind
// the read-only history endpoint. Deposit scanning must NOT use this: see GetTRXTransfersSince.
func (s *BlockchainService) GetTRXTransactions(ctx context.Context, address string) ([]TRXTransaction, error) {
	page, err := s.fetchTRXPage(ctx, address, "desc", 0)
	if err != nil {
		return nil, err
	}
	// Hide address-poisoning dust from the read-only history. An incoming transfer below minCreditSun is
	// the same sub-0.001-TRX spray the deposit monitor already refuses to CREDIT (workers.go) — poisoners
	// copy an address suffix and send a few sun so their address shows up next to real payments. This is a
	// DISPLAY threshold (poisoning hygiene), NOT a money rule: it never touches crediting, the draw, or the
	// scanner (GetTRXTransfersSince keeps the raw page), only what the lottery transparency / wallet /
	// activity cards render — where a "+0.00 Unknown" row is pure noise and inflates unique_participants.
	out := make([]TRXTransaction, 0, len(page.Transfers))
	for _, t := range page.Transfers {
		if t.Type == "in" && t.AmountSun < minCreditSun {
			continue
		}
		out = append(out, t)
	}
	return out, nil
}

// GetTRXTransfersSince reads an address's transfers FORWARD from a block time — oldest first,
// starting at `sinceMs` inclusive.
//
// The direction is the whole point, and it is what lets a scanner keep its promise. Read newest-first
// and a full page means the OLDEST rows in the window are the ones cut off — exactly the transfers a
// cursor is about to advance over, invisibly. Read oldest-first from the cursor and a full page simply
// means the cursor advances as far as the page reaches and the next tick continues from there:
// contiguous, no gap, and progress is guaranteed rather than hoped for.
//
// Verified against nile.trongrid.io on 2026-07-17 — `min_timestamp` IS honoured (5 rows → 2 when set),
// it is INCLUSIVE at the boundary, and `order_by=block_timestamp,asc` is accepted and really does sort
// ascending. An earlier draft of this file asserted the endpoint had no such parameter and built a
// warning around that; the assertion was simply false, and this codebase was already passing
// `min_timestamp` to the sibling TRC-20 endpoint (pkg/tron/client.go). Probe the API, don't assume it.
//
// Inclusivity is load-bearing: the transfer sitting exactly on the cursor comes back every time and is
// skipped by the (tx_hash, user) dedup rather than by arithmetic. Block times are coarse enough for two
// transfers to share a millisecond, and an exclusive boundary would drop the second one forever.
func (s *BlockchainService) GetTRXTransfersSince(ctx context.Context, address string, sinceMs int64) (*TRXPage, error) {
	return s.fetchTRXPage(ctx, address, "asc", sinceMs)
}

// fetchTRXPage is the shared reader. minTimestamp <= 0 means "no lower bound".
func (s *BlockchainService) fetchTRXPage(ctx context.Context, address, order string, minTimestamp int64) (*TRXPage, error) {
	type trxResp struct {
		Success bool `json:"success"`
		Data    []struct {
			TxID string `json:"txID"`
			Ret  []struct {
				ContractRet string `json:"contractRet"`
			} `json:"ret"`
			BlockNumber int64 `json:"blockNumber"`
			// The chain's clock. Named block_timestamp in the response; this is the field
			// order_by=block_timestamp,desc sorts by, and the one BlockTime carries.
			BlockTimestamp int64 `json:"block_timestamp"`
			RawData        struct {
				// The SIGNER's clock. Deliberately not surfaced: it looks like a timestamp and is
				// not one anybody can rely on. See TRXTransaction.BlockTime.
				Timestamp int64 `json:"timestamp"`
				Contract  []struct {
					Parameter struct {
						Value struct {
							Amount int64  `json:"amount"`
							Owner  string `json:"owner_address"`
							To     string `json:"to_address"`
						} `json:"value"`
					} `json:"parameter"`
					Type string `json:"type"`
				} `json:"contract"`
			} `json:"raw_data"`
		} `json:"data"`
	}

	var resp trxResp
	path := fmt.Sprintf("/v1/accounts/%s/transactions?limit=%d&order_by=block_timestamp,%s", address, trxPageLimit, order)
	if minTimestamp > 0 {
		path += fmt.Sprintf("&min_timestamp=%d", minTimestamp)
	}
	if err := s.client.GetRaw(ctx, path, &resp); err != nil {
		return nil, err
	}

	page := &TRXPage{
		RawCount: len(resp.Data),
		Full:     len(resp.Data) >= trxPageLimit,
	}
	var result []TRXTransaction
	for _, tx := range resp.Data {
		// Measured on the RAW row, before the TransferContract filter: a row we chose not to credit is
		// still a row we have read, and the scanner's cursor is allowed to move past it.
		if tx.BlockTimestamp > page.MaxBlockTime {
			page.MaxBlockTime = tx.BlockTimestamp
		}
		contractRet := ""
		if len(tx.Ret) > 0 {
			contractRet = tx.Ret[0].ContractRet
		}
		for _, contract := range tx.RawData.Contract {
			if contract.Type != "TransferContract" {
				continue
			}
			v := contract.Parameter.Value

			// آدرس‌ها hex هستن — تبدیل به base58
			fromBase58 := tronHexToBase58(v.Owner)
			toBase58 := tronHexToBase58(v.To)

			amountSun := v.Amount
			amountTRX := float64(amountSun) / 1_000_000

			// تعیین direction نسبت به آدرس کاربر
			txType := "out"
			if toBase58 == address {
				txType = "in"
			}

			result = append(result, TRXTransaction{
				TxHash:      tx.TxID,
				Type:        txType,
				Amount:      amountTRX,
				AmountSun:   amountSun,
				From:        fromBase58,
				To:          toBase58,
				BlockTime:   tx.BlockTimestamp,
				BlockNumber: tx.BlockNumber,
				ContractRet: contractRet,
			})
		}
	}

	page.Transfers = result
	return page, nil
}
