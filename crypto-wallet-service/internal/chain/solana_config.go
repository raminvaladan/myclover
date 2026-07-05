package chain

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/gagliardetto/solana-go"
)

// LoadSolanaChains reads the ACTIVE Solana chains + their active tokens from the chains/tokens registry,
// so the service can build one SolanaAdapter per cluster. Returns nil (not an error) when no Solana chain
// is active — the case until an admin flips is_active on a chain. RPC URLs are NOT stored here; they are
// supplied from env at wiring time (kept out of git). Mirrors LoadEVMChains.
func LoadSolanaChains(ctx context.Context, db *sql.DB) ([]SolanaChain, error) {
	rows, err := db.QueryContext(ctx,
		`SELECT code, native_symbol, native_decimals, confirmations
		 FROM public.chains WHERE family = 'solana' AND is_active ORDER BY sort_order`)
	if err != nil {
		return nil, fmt.Errorf("load solana chains: %w", err)
	}
	defer rows.Close()

	byCode := make(map[string]*SolanaChain)
	order := make([]string, 0)
	for rows.Next() {
		var code, nativeSym string
		var nativeDec, conf int
		if err := rows.Scan(&code, &nativeSym, &nativeDec, &conf); err != nil {
			return nil, fmt.Errorf("scan solana chain: %w", err)
		}
		byCode[code] = &SolanaChain{
			Network:        code,
			NativeSymbol:   nativeSym,
			NativeDecimals: nativeDec,
			Confirmations:  conf,
			Tokens:         make(map[string]SolanaToken),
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
		 WHERE c.family = 'solana' AND c.is_active AND t.is_active`)
	if err != nil {
		return nil, fmt.Errorf("load solana tokens: %w", err)
	}
	defer trows.Close()
	for trows.Next() {
		var code, sym string
		var mint sql.NullString
		var dec int
		var isNative bool
		if err := trows.Scan(&code, &sym, &mint, &dec, &isNative); err != nil {
			return nil, fmt.Errorf("scan solana token: %w", err)
		}
		c, ok := byCode[code]
		if !ok {
			continue
		}
		var mintPub solana.PublicKey
		if mint.Valid && strings.TrimSpace(mint.String) != "" {
			p, perr := solana.PublicKeyFromBase58(strings.TrimSpace(mint.String))
			if perr != nil {
				return nil, fmt.Errorf("invalid mint %q for %s/%s: %w", mint.String, code, sym, perr)
			}
			mintPub = p
		}
		c.Tokens[strings.ToUpper(sym)] = SolanaToken{Mint: mintPub, Decimals: dec, IsNative: isNative}
	}
	if err := trows.Err(); err != nil {
		return nil, err
	}

	out := make([]SolanaChain, 0, len(order))
	for _, code := range order {
		out = append(out, *byCode[code])
	}
	return out, nil
}
