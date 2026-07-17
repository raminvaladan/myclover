package chain

import (
	"context"
	"database/sql"
	"fmt"
	"math/big"
	"strings"

	"github.com/ethereum/go-ethereum/common"
)

// LoadEVMChains reads the ACTIVE EVM chains + their active tokens from the chains/tokens registry, so the
// service can build one EvmAdapter per chain. Returns nil (not an error) when no EVM chain is active —
// the case until an admin flips is_active on a chain. RPC URLs are NOT stored here; they are supplied
// from env at wiring time (kept out of git).
func LoadEVMChains(ctx context.Context, db *sql.DB) ([]EVMChain, error) {
	rows, err := db.QueryContext(ctx,
		`SELECT code, chain_id, native_symbol, native_decimals, confirmations
		 FROM public.chains WHERE family = 'evm' AND is_active ORDER BY sort_order`)
	if err != nil {
		return nil, fmt.Errorf("load evm chains: %w", err)
	}
	defer rows.Close()

	byCode := make(map[string]*EVMChain)
	order := make([]string, 0)
	for rows.Next() {
		var code, nativeSym string
		var chainID sql.NullInt64
		var nativeDec, conf int
		if err := rows.Scan(&code, &chainID, &nativeSym, &nativeDec, &conf); err != nil {
			return nil, fmt.Errorf("scan evm chain: %w", err)
		}
		// A chain with no chain_id must not be built. `chains.chain_id` is nullable — TRON and Solana
		// rows have none — so an EVM row activated without one reaches here as sql.NullInt64{Valid:
		// false}, and `big.NewInt(chainID.Int64)` reads that as a confident ZERO.
		//
		// The chain id is what binds a signature to one network; on this version of go-ethereum
		// (v1.17.3) a zero one is not merely wrong, it PANICS inside LatestSignerForChainID → every
		// transfer on that chain dies as a recovered 500 with nothing in it that names the cause.
		// Refusing at load time turns that into one startup error naming the row.
		//
		// ⚠️ The 2026-07-06 review recorded this as "replay-able non-EIP-155 signing" — true of older
		// go-ethereum, where EIP155Signer.SignatureValues skipped the chain id when it was 0 and fell
		// back to Homestead's V=27/28, valid on every chain at once. Measured on v1.17.3: it panics
		// instead. The finding was real and its stated impact was not; the guard is worth having either
		// way, and the note is here because the next person to read that backlog will believe it.
		if !chainID.Valid || chainID.Int64 <= 0 {
			return nil, fmt.Errorf(
				"evm chain %q is active with chain_id=%v: a chain id is what binds a signature to one network, and this service will not sign without it — set chains.chain_id for %q or deactivate it",
				code, chainID.Int64, code)
		}
		byCode[code] = &EVMChain{
			Network:        code,
			ChainID:        big.NewInt(chainID.Int64),
			NativeSymbol:   nativeSym,
			NativeDecimals: nativeDec,
			Confirmations:  conf,
			Tokens:         make(map[string]EVMToken),
		}
		order = append(order, code)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(order) == 0 {
		return nil, nil
	}

	trows, err := db.QueryContext(ctx,
		`SELECT t.chain_code, t.symbol, t.contract_address, t.decimals, t.is_native
		 FROM public.tokens t JOIN public.chains c ON c.code = t.chain_code
		 WHERE c.family = 'evm' AND c.is_active AND t.is_active`)
	if err != nil {
		return nil, fmt.Errorf("load evm tokens: %w", err)
	}
	defer trows.Close()
	for trows.Next() {
		var code, sym string
		var contract sql.NullString
		var dec int
		var isNative bool
		if err := trows.Scan(&code, &sym, &contract, &dec, &isNative); err != nil {
			return nil, fmt.Errorf("scan evm token: %w", err)
		}
		c, ok := byCode[code]
		if !ok {
			continue
		}
		var addr common.Address
		if contract.Valid {
			addr = common.HexToAddress(contract.String)
		}
		c.Tokens[strings.ToUpper(sym)] = EVMToken{Contract: addr, Decimals: dec, IsNative: isNative}
	}
	if err := trows.Err(); err != nil {
		return nil, err
	}

	out := make([]EVMChain, 0, len(order))
	for _, code := range order {
		out = append(out, *byCode[code])
	}
	return out, nil
}
