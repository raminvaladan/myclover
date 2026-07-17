// Package chain is the multi-chain seam for the wallet service. Each supported network is driven by an
// Adapter; a Registry maps a network code (chains.code, e.g. "tron_nile") to its adapter. TronAdapter
// delegates to the existing, battle-tested TRON services (so TRON behavior is unchanged); EvmAdapter
// (Phase 3b) implements the same contract with go-ethereum. Handlers resolve the adapter by the request's
// network and call it — so adding a chain is a matter of registering another Adapter.
package chain

import (
	"context"

	"github.com/yourusername/crypto-wallet-service/internal/domain"
	"github.com/yourusername/crypto-wallet-service/internal/service"
)

// Family groups networks that share key derivation + signing.
type Family string

const (
	FamilyTron   Family = "tron"
	FamilyEVM    Family = "evm"
	FamilySolana Family = "solana"
)

// Balance is a wallet's holdings on one network: the stablecoin (in token units) plus the native gas
// token.
//
// ⚠️ NativeSmallest is EXACT on TRON and Solana, and cannot be trusted on an 18-decimal EVM chain. An
// int64 tops out at ~9.22e18, which is 9.22 ETH — an ordinary balance, not an exotic one — so wei
// simply does not fit. Use Native for anything that decides something.
//
// The comment here used to say "capped for EVM wei", which was false in the direction that matters: the
// value was not capped, it was replaced by ZERO. That is finding #17's shape exactly — a lower layer
// inventing a number when the honest answer is "I cannot express this" — and P0.7 spent a phase
// removing it from the .NET side. It survives here only because nothing reads the field yet (grep:
// no reader in the webapp or .NET) and EVM is dormant. It is now at least loud (see EvmAdapter.Balance).
// The real fix is the int64→big.Int rework that gates EVM activation.
type Balance struct {
	Token          float64 `json:"token_balance"`
	TokenSymbol    string  `json:"token_symbol"`
	Native         float64 `json:"native_balance"`
	NativeSymbol   string  `json:"native_symbol"`
	NativeSmallest int64   `json:"native_smallest"`
}

// Adapter is the per-network on-chain driver. All methods are network-scoped to the adapter instance.
type Adapter interface {
	// Network is the chains.code this adapter serves (e.g. "tron_nile").
	Network() string
	// Family groups derivation/signing behaviour (tron | evm).
	Family() Family
	// ConfirmationTarget is how many confirmations mark a tx final on this network.
	ConfirmationTarget() int

	// CreateWallet / GenerateLotteryWallet mint (derive + encrypt + persist) a wallet on this network.
	CreateWallet(ctx context.Context, userID string) (*domain.Wallet, error)
	GenerateLotteryWallet(ctx context.Context, lotteryID string) (*domain.Wallet, error)

	// ValidateAddress reports whether addr is a real address on this network, returning an error that
	// names the problem. "Real" means the chain's own integrity check passes — TRON's Base58Check
	// checksum, EVM's EIP-55 when the caller supplied one — not merely that the string looks the part.
	//
	// This sits on the interface rather than in each TransferNative because a coin sent to a
	// well-formed address nobody holds the key to is gone, with a real transaction hash and a
	// successful-looking row in the ledger to remember it by (finding #19). Every chain must answer for
	// its own address format; the answer cannot be inherited from TRON's.
	ValidateAddress(addr string) error

	// Balance returns the stablecoin + native balance for an address.
	Balance(ctx context.Context, address, tokenSymbol string) (Balance, error)
	// CheckBalance reports whether an address has enough of the stablecoin (+ gas) for a transfer.
	CheckBalance(ctx context.Context, address string, requiredToken float64, tokenSymbol string) (*service.BalanceCheckResult, error)

	// TransferToken / TransferNative sign+broadcast a transfer from a wallet, returning the tx hash. The
	// adapter loads the wallet by id and derives its key with this network's coin type. tokenSymbol picks
	// the stablecoin (USDT/USDC); TRON ignores it (always USDT).
	TransferToken(ctx context.Context, fromWalletID, fromAddress, toAddress string, amount float64, tokenSymbol string) (string, error)
	TransferNative(ctx context.Context, fromWalletID, fromAddress, toAddress string, amountSmallest int64) (string, error)

	// Confirmations returns how many confirmations a tx currently has on this network.
	Confirmations(ctx context.Context, txHash string) (int64, error)

	// TransactionOutcome is the chain's VERDICT on a broadcast tx, not just its depth: a transaction can
	// sit in a block and still have moved nothing. Every chain must answer this, because it is what lets
	// a caller record a payout only once the money provably moved. Returning an error means "unknown"
	// (chain unreachable) — never a verdict.
	TransactionOutcome(ctx context.Context, txHash string) (service.TxOutcome, error)
}
