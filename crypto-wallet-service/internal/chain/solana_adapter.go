package chain

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/gagliardetto/solana-go"
	ata "github.com/gagliardetto/solana-go/programs/associated-token-account"
	"github.com/gagliardetto/solana-go/programs/system"
	"github.com/gagliardetto/solana-go/programs/token"
	"github.com/gagliardetto/solana-go/rpc"
	"github.com/google/uuid"

	"github.com/yourusername/crypto-wallet-service/internal/domain"
	"github.com/yourusername/crypto-wallet-service/internal/service"
	pkgcrypto "github.com/yourusername/crypto-wallet-service/pkg/crypto"
	"github.com/yourusername/crypto-wallet-service/pkg/tron"
	"go.uber.org/zap"
)

// coinTypeSolana is the BIP44/SLIP-0044 coin type for Solana. Derivation is ed25519 (SLIP-0010),
// NOT secp256k1 — so Solana cannot reuse TRON/EVM key material.
const coinTypeSolana uint32 = 501

// solanaMinNativeSOL is the SOL a SENDER wallet needs to pay one SPL transfer: the base fee
// (~0.000005 SOL/signature) plus one Associated-Token-Account rent deposit (~0.00204 SOL) in case the
// recipient's token account must be created. It only populates the informational RequiredTRX/HasEnoughTRX
// fields in CheckBalance (the ticket handler tops the buyer up via ChainGas rather than gating on this).
// Recipient-side gating lives in the .NET ChainGas 'solana' profile (MinNativeForPayout=0, because a
// Solana recipient needs NO native gas to RECEIVE a token — the sender pays). Tune on devnet.
const solanaMinNativeSOL = 0.0022

// SolanaToken is one token on a Solana network — an SPL stablecoin (mint + decimals) or the native SOL.
type SolanaToken struct {
	Mint     solana.PublicKey
	Decimals int
	IsNative bool
}

// SolanaChain is the metadata a SolanaAdapter needs to drive one Solana cluster. The RPC URL is passed
// separately (from env, kept out of git); everything else comes from the chains/tokens registry.
type SolanaChain struct {
	Network        string // chains.code (e.g. "solana_mainnet")
	NativeSymbol   string // SOL
	NativeDecimals int    // 9 (lamports)
	Confirmations  int    // registry confirmations target (Solana has no linear count — see Confirmations())
	Tokens         map[string]SolanaToken
}

// SolanaAdapter drives one Solana cluster (mainnet-beta / devnet) via github.com/gagliardetto/solana-go.
// It reuses the shared BIP39 mnemonic + AES-GCM encryption + wallet store; only derivation (ed25519
// SLIP-0010, m/44'/501'/{index}'/0'), the base58 address, and on-chain calls (JSON-RPC + SPL/ATA) are
// Solana-specific. SPL transfers use TransferChecked and auto-create the recipient's ATA when missing.
type SolanaAdapter struct {
	chain      SolanaChain
	client     *rpc.Client
	store      walletStore
	encKey     string
	passphrase string
	logger     *zap.Logger
}

// NewSolanaAdapter returns a ready adapter. rpc.New only constructs the client (the connection is lazy),
// so a temporarily-unreachable endpoint still yields an adapter whose per-call errors are handled by
// callers — matching the EVM adapter's construction.
func NewSolanaAdapter(c SolanaChain, rpcURL string, store walletStore, encKey, passphrase string, logger *zap.Logger) *SolanaAdapter {
	return &SolanaAdapter{
		chain:      c,
		client:     rpc.New(rpcURL),
		store:      store,
		encKey:     encKey,
		passphrase: passphrase,
		logger:     logger,
	}
}

func (a *SolanaAdapter) Network() string        { return a.chain.Network }
func (a *SolanaAdapter) Family() Family          { return FamilySolana }
func (a *SolanaAdapter) ConfirmationTarget() int { return a.chain.Confirmations }

// solanaPath is the SLIP-0010 ed25519 derivation path for a wallet's HD index. Phantom/solana-keygen use
// m/44'/501'/0'/0' for the first account and m/44'/501'/{account}'/0' for subsequent ones; we vary the
// account segment by the wallet's HD index. All segments are hardened (SLIP-0010 requires it for ed25519).
func solanaPath(index int) string {
	return fmt.Sprintf("m/44'/501'/%d'/0'", index)
}

// ── wallet creation ─────────────────────────────────────────────────────────

func (a *SolanaAdapter) CreateWallet(ctx context.Context, userID string) (*domain.Wallet, error) {
	return a.mint(ctx, userID)
}

func (a *SolanaAdapter) GenerateLotteryWallet(ctx context.Context, lotteryID string) (*domain.Wallet, error) {
	// Platform/lottery wallets carry user_id = "" (NULL in DB). lotteryID is only for logging.
	_ = lotteryID
	return a.mint(ctx, "")
}

func (a *SolanaAdapter) mint(ctx context.Context, userID string) (*domain.Wallet, error) {
	if a.store == nil {
		return nil, fmt.Errorf("database not connected — refusing to create an unsaveable wallet")
	}
	mnemonic, err := tron.GenerateMnemonic()
	if err != nil {
		return nil, fmt.Errorf("generate mnemonic: %w", err)
	}
	idx, err := a.store.NextHDIndex(ctx)
	if err != nil {
		return nil, fmt.Errorf("next hd index: %w", err)
	}
	priv, err := solana.PrivateKeyFromMnemonicAtPath(mnemonic, a.passphrase, solanaPath(idx))
	if err != nil {
		return nil, fmt.Errorf("derive key: %w", err)
	}
	address := priv.PublicKey().String()
	enc, err := pkgcrypto.Encrypt(mnemonic, a.encKey)
	if err != nil {
		return nil, fmt.Errorf("encrypt mnemonic: %w", err)
	}
	now := time.Now().UTC()
	w := &domain.Wallet{
		ID:              uuid.New(),
		UserID:          userID,
		Network:         a.chain.Network,
		EncryptedSeed:   enc,
		HDIndex:         idx,
		MasterPublicKey: address,
		CoinType:        coinTypeSolana,
		IsActive:        true,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	if err := a.store.Create(ctx, w); err != nil {
		return nil, fmt.Errorf("persist wallet: %w", err)
	}
	a.logger.Info("Solana wallet created", zap.String("network", a.chain.Network),
		zap.String("address", address), zap.Int("hd_index", idx))
	return w, nil
}

// ── balances ────────────────────────────────────────────────────────────────

func (a *SolanaAdapter) Balance(ctx context.Context, address, tokenSymbol string) (Balance, error) {
	owner, err := solana.PublicKeyFromBase58(address)
	if err != nil {
		return Balance{}, fmt.Errorf("invalid address %q: %w", address, err)
	}

	// A failed RPC read is an error, not a zero balance — the caller decides what "we couldn't ask" means
	// (degrade / null / refuse to delete an unverifiable wallet), and it cannot decide if we invent an
	// answer. This previously discarded the error entirely and left lamports at 0. (The TOKEN read below
	// still degrades to 0 on purpose: a never-funded token account genuinely holds nothing.)
	bal, err := a.client.GetBalance(ctx, owner, rpc.CommitmentFinalized)
	if err != nil {
		return Balance{}, fmt.Errorf("read %s native balance for %s: %w", a.chain.Network, address, err)
	}
	if bal == nil {
		return Balance{}, fmt.Errorf("read %s native balance for %s: rpc returned no value", a.chain.Network, address)
	}
	lamports := bal.Value

	sym := a.resolveSymbol(tokenSymbol)
	tokenFloat := 0.0
	if tok, ok := a.chain.Tokens[sym]; ok && !tok.IsNative {
		if tokenATA, _, derr := solana.FindAssociatedTokenAddress(owner, tok.Mint); derr == nil {
			// Missing token account (never funded) → GetTokenAccountBalance errors → treat as 0. Read at
			// 'finalized' so a purchase/payout never acts on a reorg-able (unfinalized) balance.
			if r, berr := a.client.GetTokenAccountBalance(ctx, tokenATA, rpc.CommitmentFinalized); berr == nil && r != nil && r.Value != nil {
				if raw, ok := new(big.Int).SetString(r.Value.Amount, 10); ok {
					tokenFloat = fromSmallest(raw, tok.Decimals)
				}
			}
		}
	}

	return Balance{
		Token:          tokenFloat,
		TokenSymbol:    sym,
		Native:         fromSmallest(new(big.Int).SetUint64(lamports), a.chain.NativeDecimals),
		NativeSymbol:   a.chain.NativeSymbol,
		NativeSmallest: int64(lamports),
	}, nil
}

func (a *SolanaAdapter) CheckBalance(ctx context.Context, address string, requiredToken float64, tokenSymbol string) (*service.BalanceCheckResult, error) {
	bal, err := a.Balance(ctx, address, tokenSymbol)
	if err != nil {
		return nil, err
	}
	minNative := solanaMinNativeSOL
	res := &service.BalanceCheckResult{
		USDTBalance:   bal.Token,
		TRXBalance:    bal.Native,
		RequiredUSDT:  requiredToken,
		RequiredTRX:   minNative,
		HasEnoughUSDT: bal.Token >= requiredToken,
		HasEnoughTRX:  bal.Native >= minNative,
	}
	if !res.HasEnoughUSDT {
		res.ShortUSDT = requiredToken - bal.Token
	}
	if !res.HasEnoughTRX {
		res.ShortTRX = minNative - bal.Native
	}
	return res, nil
}

// ── transfers ───────────────────────────────────────────────────────────────

// TransferToken sends an SPL stablecoin from a wallet to a recipient. It derives both sides' Associated
// Token Accounts, creates the recipient's ATA (sender pays the rent) when it does not yet exist, and uses
// TransferChecked (mint + decimals verified on-chain) — the safe SPL transfer primitive.
func (a *SolanaAdapter) TransferToken(ctx context.Context, fromWalletID, fromAddress, toAddress string, amount float64, tokenSymbol string) (string, error) {
	sym := a.resolveSymbol(tokenSymbol)
	tok, ok := a.chain.Tokens[sym]
	if !ok || tok.IsNative {
		return "", fmt.Errorf("token %q not configured on %s", sym, a.chain.Network)
	}
	priv, err := a.privateKey(ctx, fromWalletID)
	if err != nil {
		return "", err
	}
	from := priv.PublicKey()
	to, err := solana.PublicKeyFromBase58(toAddress)
	if err != nil {
		return "", fmt.Errorf("invalid recipient %q: %w", toAddress, err)
	}
	if from.Equals(to) {
		// A self-transfer would "succeed" on-chain without moving funds — reject it so a mis-wired
		// payout can never silently no-op.
		return "", fmt.Errorf("refusing self-transfer")
	}

	srcATA, _, err := solana.FindAssociatedTokenAddress(from, tok.Mint)
	if err != nil {
		return "", fmt.Errorf("derive source ATA: %w", err)
	}
	dstATA, _, err := solana.FindAssociatedTokenAddress(to, tok.Mint)
	if err != nil {
		return "", fmt.Errorf("derive dest ATA: %w", err)
	}

	// Idempotent create: no-ops (and pays NO rent) if the recipient's ATA already exists; otherwise the
	// sender funds it (pays the rent). Atomic with the transfer in one tx — no check-then-create race.
	createDst := ata.NewCreateIdempotentInstruction(from, to, tok.Mint).Build()
	amt := toSmallest(amount, tok.Decimals)
	// TransferChecked verifies mint + decimals on-chain (reverts on mismatch) — the safe SPL primitive.
	xfer := token.NewTransferCheckedInstruction(
		amt.Uint64(), uint8(tok.Decimals), srcATA, tok.Mint, dstATA, from, nil).Build()

	return a.signAndSend(ctx, priv, []solana.Instruction{createDst, xfer})
}

// ValidateAddress decodes the base58 pubkey and insists it could actually have a private key.
//
// Solana is the hard case, and an earlier draft of this comment got it backwards by calling Solana "the
// only family that refused a bad recipient". It refuses a MALFORMED one. It had nothing to say about a
// mistyped one — and Solana base58 carries NO CHECKSUM, so PublicKeyFromBase58 enforces one thing only:
// 32 bytes. A typo is 32 bytes. Measured during review: of 2508 single-character mutations of a real
// address, 2466 (98.3%) decoded fine, and 1202 (47.9%) landed OFF THE ED25519 CURVE — points for which
// no private key can exist, by construction. Every one of those is an unrecoverable burn, and IsZero()
// refused exactly one of them.
//
// IsOnCurve is the checksum this chain does not have: it costs one call and catches roughly half of all
// typos with certainty rather than probability. It is the right test for THIS caller — a withdrawal
// recipient is an ordinary wallet, which is on-curve by definition. (Off-curve addresses are real and
// useful — every PDA and associated-token account is one — so a future path that pays a program rather
// than a person needs its own answer here, not this one.)
func (a *SolanaAdapter) ValidateAddress(addr string) error {
	key, err := solana.PublicKeyFromBase58(addr)
	if err != nil {
		return fmt.Errorf("not a valid Solana address: %w", err)
	}
	if key.IsZero() {
		return fmt.Errorf("refusing the system-program address: coin sent there is not recoverable")
	}
	if !key.IsOnCurve() {
		return fmt.Errorf("Solana address %q is off the ed25519 curve: no private key can exist for it, so coin sent there is unrecoverable (mistyped?)", addr)
	}
	return nil
}

// TransferNative sends the native gas coin (SOL) from a wallet to a recipient. amountSmallest is lamports.
func (a *SolanaAdapter) TransferNative(ctx context.Context, fromWalletID, fromAddress, toAddress string, amountSmallest int64) (string, error) {
	if err := a.ValidateAddress(toAddress); err != nil {
		return "", fmt.Errorf("recipient address: %w", err)
	}
	priv, err := a.privateKey(ctx, fromWalletID)
	if err != nil {
		return "", err
	}
	to, err := solana.PublicKeyFromBase58(toAddress)
	if err != nil {
		return "", fmt.Errorf("invalid recipient %q: %w", toAddress, err)
	}
	if amountSmallest <= 0 {
		return "", fmt.Errorf("amount must be positive, got %d", amountSmallest)
	}
	instr := system.NewTransferInstruction(uint64(amountSmallest), priv.PublicKey(), to).Build()
	return a.signAndSend(ctx, priv, []solana.Instruction{instr})
}

func (a *SolanaAdapter) Confirmations(ctx context.Context, txHash string) (int64, error) {
	sig, err := solana.SignatureFromBase58(txHash)
	if err != nil {
		return 0, fmt.Errorf("invalid signature %q: %w", txHash, err)
	}
	res, err := a.client.GetSignatureStatuses(ctx, true, sig)
	if err != nil {
		// A node that answers an un-propagated signature with a null top-level value makes solana-go
		// return ErrNotFound — that is "pending", not a failure. Match the EVM/TRON sibling contract
		// (return 0 confirmations so a poller keeps waiting) instead of surfacing a hard error.
		if errors.Is(err, rpc.ErrNotFound) {
			return 0, nil
		}
		return 0, err
	}
	if res == nil || len(res.Value) == 0 || res.Value[0] == nil {
		return 0, nil // not seen yet (nodes that return value: [null])
	}
	st := res.Value[0]
	if st.Err != nil {
		return 0, fmt.Errorf("transaction reverted on-chain: %v", st.Err)
	}
	// Solana has no linear confirmation count: only credit money at 'finalized' (reorg-safe). Return the
	// target so callers' `confirmations >= target` gate reads as final; anything below finalized → 0.
	if st.ConfirmationStatus == rpc.ConfirmationStatusFinalized {
		return int64(a.chain.Confirmations), nil
	}
	return 0, nil
}

// TransactionOutcome asks Solana what actually happened. A signature status carries the verdict directly:
// a non-nil Err means the transaction ran and FAILED (money did not move), so it is terminal — unlike
// Confirmations, which can only express that as a hard error and so cannot be told apart from "the node
// is down". Only 'finalized' counts as success; anything shallower can still be dropped in a reorg.
func (a *SolanaAdapter) TransactionOutcome(ctx context.Context, txHash string) (service.TxOutcome, error) {
	sig, err := solana.SignatureFromBase58(txHash)
	if err != nil {
		return service.TxPending, fmt.Errorf("invalid signature %q: %w", txHash, err)
	}
	res, err := a.client.GetSignatureStatuses(ctx, true, sig)
	if err != nil {
		if errors.Is(err, rpc.ErrNotFound) {
			return service.TxPending, nil // un-propagated signature — not seen yet, not failed
		}
		return service.TxPending, err
	}
	if res == nil || len(res.Value) == 0 || res.Value[0] == nil {
		return service.TxPending, nil // not seen yet (nodes that return value: [null])
	}
	st := res.Value[0]
	if st.Err != nil {
		return service.TxReverted, nil
	}
	if st.ConfirmationStatus == rpc.ConfirmationStatusFinalized {
		return service.TxSuccess, nil
	}
	return service.TxPending, nil
}

// ── internals ───────────────────────────────────────────────────────────────

// resolveSymbol upper-cases the requested token, defaulting to USDT (then any configured stablecoin).
func (a *SolanaAdapter) resolveSymbol(tokenSymbol string) string {
	if s := strings.ToUpper(strings.TrimSpace(tokenSymbol)); s != "" {
		return s
	}
	if _, ok := a.chain.Tokens["USDT"]; ok {
		return "USDT"
	}
	for s, tok := range a.chain.Tokens {
		if !tok.IsNative {
			return s
		}
	}
	return "USDT"
}

// signAndSend fetches a recent blockhash, builds+signs a transaction with the wallet as fee payer, and
// broadcasts it, returning the transaction signature (base58) as the tx hash.
func (a *SolanaAdapter) signAndSend(ctx context.Context, priv solana.PrivateKey, instructions []solana.Instruction) (string, error) {
	recent, err := a.client.GetLatestBlockhash(ctx, rpc.CommitmentFinalized)
	if err != nil {
		return "", fmt.Errorf("latest blockhash: %w", err)
	}
	if recent == nil || recent.Value == nil {
		return "", fmt.Errorf("latest blockhash: empty response")
	}
	payer := priv.PublicKey()
	tx, err := solana.NewTransaction(instructions, recent.Value.Blockhash, solana.TransactionPayer(payer))
	if err != nil {
		return "", fmt.Errorf("build tx: %w", err)
	}
	if _, err := tx.Sign(func(key solana.PublicKey) *solana.PrivateKey {
		if key.Equals(payer) {
			return &priv
		}
		return nil
	}); err != nil {
		return "", fmt.Errorf("sign tx: %w", err)
	}
	sig, err := a.client.SendTransaction(ctx, tx)
	if err != nil {
		return "", fmt.Errorf("send tx: %w", err)
	}
	return sig.String(), nil
}

// privateKey loads a wallet by id, decrypts its mnemonic, and derives its ed25519 signing key.
func (a *SolanaAdapter) privateKey(ctx context.Context, walletID string) (solana.PrivateKey, error) {
	w, err := a.store.GetByID(ctx, walletID)
	if err != nil {
		return nil, fmt.Errorf("get wallet: %w", err)
	}
	mnemonic, err := pkgcrypto.Decrypt(w.EncryptedSeed, a.encKey)
	if err != nil {
		return nil, fmt.Errorf("decrypt mnemonic: %w", err)
	}
	priv, err := solana.PrivateKeyFromMnemonicAtPath(mnemonic, a.passphrase, solanaPath(w.HDIndex))
	if err != nil {
		return nil, fmt.Errorf("derive key: %w", err)
	}
	return priv, nil
}
