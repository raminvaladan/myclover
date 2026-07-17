package chain

import (
	"context"
	"crypto/ecdsa"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/btcsuite/btcd/btcutil/hdkeychain"
	"github.com/btcsuite/btcd/chaincfg"
	ethereum "github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	ethcrypto "github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"
	"github.com/google/uuid"

	"github.com/yourusername/crypto-wallet-service/internal/domain"
	"github.com/yourusername/crypto-wallet-service/internal/service"
	pkgcrypto "github.com/yourusername/crypto-wallet-service/pkg/crypto"
	"github.com/yourusername/crypto-wallet-service/pkg/tron"
	"go.uber.org/zap"
)

// coinTypeEVM is the BIP44 coin type shared by all EVM chains (Ethereum). Derivation path is
// m/44'/60'/0'/0/{index}.
const coinTypeEVM uint32 = 60

// erc20 method selectors (first 4 bytes of keccak256 of the signature).
var (
	selBalanceOf = []byte{0x70, 0xa0, 0x82, 0x31} // balanceOf(address)
	selTransfer  = []byte{0xa9, 0x05, 0x9c, 0xbb} // transfer(address,uint256)
)

// EVMToken is one token on an EVM chain — a stablecoin (contract + decimals) or the native gas coin.
type EVMToken struct {
	Contract common.Address
	Decimals int
	IsNative bool
}

// EVMChain is the metadata an EvmAdapter needs to drive one EVM network. RPC URL is passed separately
// (from env, kept out of git); everything else comes from the chains/tokens registry.
type EVMChain struct {
	Network        string // chains.code (e.g. "bsc_mainnet")
	ChainID        *big.Int
	NativeSymbol   string
	NativeDecimals int
	Confirmations  int
	Tokens         map[string]EVMToken // upper-case symbol -> token (USDT/USDC + native)
}

// walletStore is the persistence EvmAdapter needs (satisfied by postgres.WalletRepository).
type walletStore interface {
	Create(ctx context.Context, w *domain.Wallet) error
	GetByID(ctx context.Context, id string) (*domain.Wallet, error)
	NextHDIndex(ctx context.Context) (int, error)
}

// EvmAdapter drives one EVM network (BSC/Base/Arbitrum/Polygon) via go-ethereum. It reuses the shared
// BIP39 mnemonic + AES-GCM encryption + wallet store; only derivation (coin type 60), address format
// (0x/keccak), and on-chain calls (JSON-RPC) are EVM-specific.
type EvmAdapter struct {
	chain      EVMChain
	client     *ethclient.Client
	store      walletStore
	encKey     string
	passphrase string
	logger     *zap.Logger
}

// NewEvmAdapter dials the RPC endpoint and returns a ready adapter. Dial only validates the URL for HTTP
// transports (the connection is lazy), so a temporarily-unreachable node still yields an adapter whose
// per-call errors are handled by callers.
func NewEvmAdapter(c EVMChain, rpcURL string, store walletStore, encKey, passphrase string, logger *zap.Logger) (*EvmAdapter, error) {
	// Force HTTP/1.1 + a hard client timeout. On restricted networks (DPI/censorship, e.g. this host)
	// HTTP/2 to the RPC endpoint HANGS while HTTP/1.1 works — verified live: HTTP/1.1 ~1.6s vs HTTP/2
	// ~20s error. go-ethereum's default transport negotiates HTTP/2, and it has NO client timeout, so a
	// stuck POST blocks until the caller's context cancels and silently reports a zero balance. Disabling
	// HTTP/2 (ForceAttemptHTTP2=false + ALPN pinned to http/1.1) and adding a timeout fixes both.
	httpClient := &http.Client{
		Timeout: 30 * time.Second,
		Transport: &http.Transport{
			Proxy:               http.ProxyFromEnvironment,
			ForceAttemptHTTP2:   false,
			TLSClientConfig:     &tls.Config{NextProtos: []string{"http/1.1"}},
			TLSHandshakeTimeout: 12 * time.Second,
			IdleConnTimeout:     90 * time.Second,
			MaxIdleConns:        20,
			MaxConnsPerHost:     20,
		},
	}
	rpcClient, err := rpc.DialHTTPWithClient(rpcURL, httpClient)
	if err != nil {
		return nil, fmt.Errorf("dial %s (%s): %w", c.Network, rpcURL, err)
	}
	client := ethclient.NewClient(rpcClient)
	return &EvmAdapter{chain: c, client: client, store: store, encKey: encKey, passphrase: passphrase, logger: logger}, nil
}

func (a *EvmAdapter) Network() string        { return a.chain.Network }
func (a *EvmAdapter) Family() Family          { return FamilyEVM }
func (a *EvmAdapter) ConfirmationTarget() int { return a.chain.Confirmations }

// ── wallet creation ─────────────────────────────────────────────────────────

func (a *EvmAdapter) CreateWallet(ctx context.Context, userID string) (*domain.Wallet, error) {
	return a.mint(ctx, userID)
}

func (a *EvmAdapter) GenerateLotteryWallet(ctx context.Context, lotteryID string) (*domain.Wallet, error) {
	// Platform/lottery wallets carry user_id = "" (NULL in DB). lotteryID is only for logging.
	_ = lotteryID
	return a.mint(ctx, "")
}

func (a *EvmAdapter) mint(ctx context.Context, userID string) (*domain.Wallet, error) {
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
	seed := tron.MnemonicToSeed(mnemonic, a.passphrase)
	address, _, err := deriveEVMAddress(seed, uint32(idx))
	if err != nil {
		return nil, fmt.Errorf("derive address: %w", err)
	}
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
		CoinType:        coinTypeEVM,
		IsActive:        true,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	if err := a.store.Create(ctx, w); err != nil {
		return nil, fmt.Errorf("persist wallet: %w", err)
	}
	a.logger.Info("EVM wallet created", zap.String("network", a.chain.Network),
		zap.String("address", address), zap.Int("hd_index", idx))
	return w, nil
}

// ── balances ────────────────────────────────────────────────────────────────

func (a *EvmAdapter) Balance(ctx context.Context, address, tokenSymbol string) (Balance, error) {
	holder := common.HexToAddress(address)

	// Don't let an RPC failure masquerade as a real zero balance: a geoblocked or down node errors here,
	// and a silent 0 reads as "wallet is empty" to every caller — including the gate that refuses to delete
	// a wallet it cannot verify. Logging it was not enough; the caller was still handed the invented zero.
	// The error is the answer. (The TOKEN read below still degrades to 0 on purpose — a never-funded token
	// account genuinely holds nothing, and under native-coin-only it is not the settlement figure anyway.)
	nativeWei, err := a.client.BalanceAt(ctx, holder, nil)
	if err != nil {
		return Balance{}, fmt.Errorf("read %s native balance for %s: %w", a.chain.Network, address, err)
	}
	if nativeWei == nil {
		return Balance{}, fmt.Errorf("read %s native balance for %s: rpc returned no value", a.chain.Network, address)
	}
	// A wei balance past int64 is ~9.22 ETH — an ordinary amount, not an edge case. int64 cannot hold
	// it, so this reports 0, which is the safe direction for a balance (it can only refuse a transfer,
	// never authorise one) but is still a number we invented. Say so out loud rather than let a future
	// reader take the 0 at face value: nothing reads NativeSmallest today, and the day something does,
	// this line is the bug. See the note on chain.Balance and the int64→big.Int rework that gates EVM.
	nativeSmallest := int64(0)
	if nativeWei.IsInt64() {
		nativeSmallest = nativeWei.Int64()
	} else {
		a.logger.Warn("native balance does not fit int64 — reporting native_smallest as 0, which is a lie this field cannot avoid on an 18-decimal chain; use native_balance",
			zap.String("network", a.chain.Network), zap.String("address", address),
			zap.String("wei", nativeWei.String()))
	}

	sym := a.resolveSymbol(tokenSymbol)
	tokenFloat := 0.0
	if tok, ok := a.chain.Tokens[sym]; ok && !tok.IsNative {
		if raw, err := a.erc20BalanceOf(ctx, tok.Contract, holder); err == nil {
			tokenFloat = fromSmallest(raw, tok.Decimals)
		} else {
			a.logger.Warn("EVM token balance read failed — reporting 0",
				zap.String("network", a.chain.Network), zap.String("token", sym),
				zap.String("address", address), zap.Error(err))
		}
	} else if !ok {
		a.logger.Warn("EVM token not configured on chain — reporting 0",
			zap.String("network", a.chain.Network), zap.String("token", sym))
	}

	return Balance{
		Token:          tokenFloat,
		TokenSymbol:    sym,
		Native:         fromSmallest(nativeWei, a.chain.NativeDecimals),
		NativeSymbol:   a.chain.NativeSymbol,
		NativeSmallest: nativeSmallest,
	}, nil
}

func (a *EvmAdapter) CheckBalance(ctx context.Context, address string, requiredToken float64, tokenSymbol string) (*service.BalanceCheckResult, error) {
	bal, err := a.Balance(ctx, address, tokenSymbol)
	if err != nil {
		return nil, err
	}
	minNative := a.minGasNative(ctx)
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

func (a *EvmAdapter) TransferToken(ctx context.Context, fromWalletID, fromAddress, toAddress string, amount float64, tokenSymbol string) (string, error) {
	sym := a.resolveSymbol(tokenSymbol)
	tok, ok := a.chain.Tokens[sym]
	if !ok || tok.IsNative {
		return "", fmt.Errorf("token %q not configured on %s", sym, a.chain.Network)
	}
	priv, err := a.privateKey(ctx, fromWalletID)
	if err != nil {
		return "", err
	}
	amt := toSmallest(amount, tok.Decimals)
	data := make([]byte, 0, 4+32+32)
	data = append(data, selTransfer...)
	data = append(data, common.LeftPadBytes(common.HexToAddress(toAddress).Bytes(), 32)...)
	data = append(data, common.LeftPadBytes(amt.Bytes(), 32)...)
	return a.sendTx(ctx, priv, tok.Contract, big.NewInt(0), data)
}

// ValidateAddress rejects anything common.HexToAddress would quietly turn into an address (#19).
//
// HexToAddress does not parse — it decodes what hex it can find and left-pads the result to 20 bytes.
// "hello", "0x", "" and "0xZZ…" all come back as 0x0000…0000, which is a real, spendable-to address
// that nobody holds the key to. That is how a treasury sweep burns at the zero address and still
// produces a genuine transaction hash and a "successful sweep" in the ledger. Nothing downstream can
// recover from it, so the string has to be refused here.
func (a *EvmAdapter) ValidateAddress(addr string) error {
	if !common.IsHexAddress(addr) {
		return fmt.Errorf("not a valid EVM address: %q", addr)
	}
	// EIP-55: mixed case IS a checksum, and it is the only thing standing between a typo and a
	// permanent loss on this chain. An all-lowercase or all-uppercase address carries no checksum to
	// verify, which is legal — so only check the ones that claim one, and check those strictly.
	//
	// Compare the HEX PARTS, not the raw strings. `common.HexToAddress(addr).Hex()` always returns a
	// lowercase "0x" prefix, while IsHexAddress happily accepts a bare 40-hex address and a "0X"
	// prefix — so `.Hex() != addr` called those correct addresses typos, printed a "correction"
	// identical to the input, and produced the tell-tale asymmetry that a bare LOWERCASE address passed
	// while a bare CHECKSUMMED one was refused. Supplying the checksum was the only way to fail.
	hexPart := strings.TrimPrefix(strings.TrimPrefix(addr, "0x"), "0X")
	if hexPart != strings.ToLower(hexPart) && hexPart != strings.ToUpper(hexPart) {
		canonical := common.HexToAddress(addr).Hex() // "0x" + EIP-55
		if hexPart != strings.TrimPrefix(canonical, "0x") {
			return fmt.Errorf("EVM address %q fails its EIP-55 checksum (mistyped?); the checksummed form is %s",
				addr, canonical)
		}
	}
	if common.HexToAddress(addr) == (common.Address{}) {
		return fmt.Errorf("refusing the zero address: coin sent there is burned")
	}
	return nil
}

func (a *EvmAdapter) TransferNative(ctx context.Context, fromWalletID, fromAddress, toAddress string, amountSmallest int64) (string, error) {
	// Checked here as well as at the handler, because this is the last point at which the string is
	// still a string: one line further on it becomes 20 bytes and every trace of what went wrong is gone.
	if err := a.ValidateAddress(toAddress); err != nil {
		return "", fmt.Errorf("recipient address: %w", err)
	}
	if amountSmallest <= 0 {
		return "", fmt.Errorf("amount must be positive, got %d", amountSmallest)
	}
	priv, err := a.privateKey(ctx, fromWalletID)
	if err != nil {
		return "", err
	}
	return a.sendTx(ctx, priv, common.HexToAddress(toAddress), big.NewInt(amountSmallest), nil)
}

func (a *EvmAdapter) Confirmations(ctx context.Context, txHash string) (int64, error) {
	receipt, err := a.client.TransactionReceipt(ctx, common.HexToHash(txHash))
	if err != nil || receipt == nil {
		return 0, nil // pending / not yet mined
	}
	latest, err := a.client.BlockNumber(ctx)
	if err != nil {
		return 0, fmt.Errorf("block number: %w", err)
	}
	conf := int64(latest) - receipt.BlockNumber.Int64()
	if conf < 0 {
		conf = 0
	}
	return conf, nil
}

// TransactionOutcome asks the EVM chain what actually happened. Unlike TRON, an EVM receipt's Status is
// authoritative and always present: 0 means the transaction was mined and REVERTED (money did not move,
// only gas burned), 1 means it executed. No receipt at all → not mined yet (or dropped — the receipt
// cannot tell those apart), which is "pending", not failure.
func (a *EvmAdapter) TransactionOutcome(ctx context.Context, txHash string) (service.TxOutcome, error) {
	receipt, err := a.client.TransactionReceipt(ctx, common.HexToHash(txHash))
	if err != nil {
		// ethereum.NotFound is the normal "not mined yet" answer; anything else means we could not ask.
		if errors.Is(err, ethereum.NotFound) {
			return service.TxPending, nil
		}
		return service.TxPending, fmt.Errorf("tx receipt: %w", err)
	}
	if receipt == nil {
		return service.TxPending, nil
	}
	if receipt.Status != types.ReceiptStatusSuccessful {
		return service.TxReverted, nil
	}

	latest, err := a.client.BlockNumber(ctx)
	if err != nil {
		return service.TxPending, fmt.Errorf("block number: %w", err)
	}
	if int64(latest)-receipt.BlockNumber.Int64() < int64(a.chain.Confirmations) {
		return service.TxPending, nil // mined and successful, but not yet buried deep enough to be final
	}
	return service.TxSuccess, nil
}

// ── internals ───────────────────────────────────────────────────────────────

// resolveSymbol upper-cases the requested token, defaulting to USDT (then any configured stablecoin).
func (a *EvmAdapter) resolveSymbol(tokenSymbol string) string {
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

func (a *EvmAdapter) erc20BalanceOf(ctx context.Context, contract, holder common.Address) (*big.Int, error) {
	data := make([]byte, 0, 4+32)
	data = append(data, selBalanceOf...)
	data = append(data, common.LeftPadBytes(holder.Bytes(), 32)...)
	out, err := a.client.CallContract(ctx, ethereum.CallMsg{To: &contract, Data: data}, nil)
	if err != nil {
		return nil, err
	}
	return new(big.Int).SetBytes(out), nil
}

// minGasNative estimates the native gas needed for one ERC-20 transfer (~65k gas at the current price),
// with a 2x buffer, so CheckBalance can flag a wallet that can't cover fees. Best-effort.
func (a *EvmAdapter) minGasNative(ctx context.Context) float64 {
	gp, err := a.client.SuggestGasPrice(ctx)
	if err != nil || gp == nil {
		return 0.005
	}
	cost := new(big.Int).Mul(gp, big.NewInt(65000))
	return fromSmallest(cost, a.chain.NativeDecimals) * 2
}

func (a *EvmAdapter) privateKey(ctx context.Context, walletID string) (*ecdsa.PrivateKey, error) {
	w, err := a.store.GetByID(ctx, walletID)
	if err != nil {
		return nil, fmt.Errorf("get wallet: %w", err)
	}
	mnemonic, err := pkgcrypto.Decrypt(w.EncryptedSeed, a.encKey)
	if err != nil {
		return nil, fmt.Errorf("decrypt mnemonic: %w", err)
	}
	seed := tron.MnemonicToSeed(mnemonic, a.passphrase)
	_, privHex, err := deriveEVMAddress(seed, uint32(w.HDIndex))
	if err != nil {
		return nil, fmt.Errorf("derive key: %w", err)
	}
	privBytes, err := hex.DecodeString(privHex)
	if err != nil {
		return nil, fmt.Errorf("decode key: %w", err)
	}
	return ethcrypto.ToECDSA(privBytes)
}

func (a *EvmAdapter) sendTx(ctx context.Context, priv *ecdsa.PrivateKey, to common.Address, value *big.Int, data []byte) (string, error) {
	from := ethcrypto.PubkeyToAddress(priv.PublicKey)
	nonce, err := a.client.PendingNonceAt(ctx, from)
	if err != nil {
		return "", fmt.Errorf("nonce: %w", err)
	}
	gasPrice, err := a.client.SuggestGasPrice(ctx)
	if err != nil {
		return "", fmt.Errorf("gas price: %w", err)
	}
	gasLimit := uint64(21000)
	if len(data) > 0 {
		if est, err := a.client.EstimateGas(ctx, ethereum.CallMsg{From: from, To: &to, Value: value, Data: data}); err == nil {
			gasLimit = est + est/5 // +20% buffer
		} else {
			gasLimit = 120000 // conservative ERC-20 fallback
		}
	}
	tx := types.NewTransaction(nonce, to, value, gasLimit, gasPrice, data)
	signed, err := types.SignTx(tx, types.LatestSignerForChainID(a.chain.ChainID), priv)
	if err != nil {
		return "", fmt.Errorf("sign: %w", err)
	}
	if err := a.client.SendTransaction(ctx, signed); err != nil {
		return "", fmt.Errorf("send: %w", err)
	}
	return signed.Hash().Hex(), nil
}

// deriveEVMAddress derives an EVM (0x) address + hex private key at m/44'/60'/0'/0/{index}.
func deriveEVMAddress(seed []byte, index uint32) (address, privateKeyHex string, err error) {
	master, err := hdkeychain.NewMaster(seed, &chaincfg.MainNetParams)
	if err != nil {
		return "", "", err
	}
	path := []uint32{
		hdkeychain.HardenedKeyStart + 44,
		hdkeychain.HardenedKeyStart + coinTypeEVM,
		hdkeychain.HardenedKeyStart, // account 0'
		0,                           // change 0
		index,
	}
	key := master
	for _, step := range path {
		if key, err = key.Derive(step); err != nil {
			return "", "", err
		}
	}
	ecPriv, err := key.ECPrivKey()
	if err != nil {
		return "", "", err
	}
	privBytes := ecPriv.Serialize()
	ecdsaKey, err := ethcrypto.ToECDSA(privBytes)
	if err != nil {
		return "", "", err
	}
	return ethcrypto.PubkeyToAddress(ecdsaKey.PublicKey).Hex(), hex.EncodeToString(privBytes), nil
}

// toSmallest converts a token-unit float to its smallest-unit big.Int given decimals (precision via big.Float).
// SetPrec(256).SetFloat64 loads the EXACT binary value of the float64 (e.g. 1.23 is really 1.229999…), so a
// plain truncation would floor that representation error and UNDERPAY by one unit on non-terminating-binary
// amounts (1.23 → 1229999 instead of 1230000). Round half-up (amounts are always positive, validated > 0
// upstream) so the result is the nearest smallest unit.
//
// ⚠️ This comment used to end "…which also matches the TRON money path (pkg/tron/usdt.go rounds via
// 53-bit big.Float before truncating)". Both halves were wrong. The claim was false when written — the
// two functions diverge (8.11 → 8109999 there, 8110000 here), because 53-bit rounding rescues some
// amounts and not others — and the file it cited no longer exists: the TRC-20 primitives were deleted
// in Phase 4. Under native-coin-only nothing converts a float here at all; TRON takes `amount_smallest`
// as a base-10 integer string and never sees a float64. There is no parity to claim, in either
// direction. (Kept as a note because a wrong comment in money code outlives the code it described:
// the next reader simplifies against it.)
func toSmallest(amount float64, decimals int) *big.Int {
	f := new(big.Float).SetPrec(256).SetFloat64(amount)
	mult := new(big.Float).SetPrec(256).SetInt(pow10(decimals))
	f.Mul(f, mult)
	f.Add(f, big.NewFloat(0.5)) // round half-up before truncating
	out, _ := f.Int(nil)
	return out
}

// fromSmallest converts a smallest-unit big.Int back to a token-unit float given decimals.
func fromSmallest(v *big.Int, decimals int) float64 {
	if v == nil {
		return 0
	}
	f := new(big.Float).SetPrec(256).SetInt(v)
	div := new(big.Float).SetPrec(256).SetInt(pow10(decimals))
	f.Quo(f, div)
	out, _ := f.Float64()
	return out
}

func pow10(n int) *big.Int {
	return new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(n)), nil)
}
