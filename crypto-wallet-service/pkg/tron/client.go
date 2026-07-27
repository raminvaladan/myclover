package tron

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	NileRPCURL    = "https://nile.trongrid.io"
	MainnetRPCURL = "https://api.trongrid.io"
)

// Client is a TronGrid HTTP client.
type Client struct {
	rpcURL     string
	apiKey     string
	httpClient *http.Client

	// The chain's governance-set fee prices, read once and kept (see fee.go).
	feeParamsOnce sync.Mutex
	feeParams     *chainFeeParams
}

// NewClient creates a new TronGrid client.
func NewClient(rpcURL, apiKey string) *Client {
	return &Client{
		rpcURL: rpcURL,
		apiKey: apiKey,
		httpClient: &http.Client{
			Timeout: 15 * time.Second,
		},
	}
}

// get sends a GET request to the TronGrid API.
// GetRaw — public wrapper برای GET به TronGrid
func (c *Client) GetRaw(ctx context.Context, path string, result any) error {
	return c.get(ctx, path, result)
}

// AmbiguousBroadcastError says: the transfer MAY have been sent, and here is the hash to check.
//
// A transport failure on the broadcast call (timeout, connection reset, a 5xx from the node) tells us
// only that we did not hear back — NOT that the node refused the transaction. It may already be
// propagating. The signed transaction's hash is fully determined before it is ever broadcast, so the
// one thing we always know in this moment is WHICH transaction it is. Losing that hash is what turns a
// recoverable maybe into a permanent lie: the caller reads "definitely failed", re-pays or deletes the
// buyer's tickets, and if the transfer did land the money moved twice.
//
// Callers must treat this as UNRESOLVED, never as failure: record the hash, mark the payout unconfirmed,
// and let the reconciler ask the chain what actually happened.
type AmbiguousBroadcastError struct {
	TxID string // the signed transaction's hash — known before broadcast, valid to poll
	Err  error  // the underlying transport failure
}

func (e *AmbiguousBroadcastError) Error() string {
	return fmt.Sprintf("broadcast outcome unknown for tx %s (may or may not have been sent): %v", e.TxID, e.Err)
}
func (e *AmbiguousBroadcastError) Unwrap() error { return e.Err }

// TransferTRXNative — native TRX transfer روی TRON
func (c *Client) TransferTRXNative(ctx context.Context, fromAddress, toAddress string, amountSun int64, privateKeyHex string) (string, error) {
	// Both addresses are checked before we spend a call on the node, so a typo costs a 400 rather than a
	// round trip — and, for the recipient, so that it is checked at all (#19). The signer checks them
	// again against the transaction it is handed; this is the early, cheap half.
	if _, err := DecodeTronAddress(fromAddress); err != nil {
		return "", fmt.Errorf("sender address: %w", err)
	}
	if _, err := DecodeTronAddress(toAddress); err != nil {
		return "", fmt.Errorf("recipient address: %w", err)
	}
	if amountSun <= 0 {
		return "", fmt.Errorf("amount must be positive, got %d sun", amountSun)
	}

	// ساختن transaction
	payload := map[string]any{
		"owner_address": fromAddress,
		"to_address":    toAddress,
		"amount":        amountSun,
		"visible":       true,
	}

	var unsignedTx map[string]any
	if err := c.post(ctx, "/wallet/createtransaction", payload, &unsignedTx); err != nil {
		return "", fmt.Errorf("build TRX tx: %w", err)
	}

	// Sign — but only what we asked for. The intent is the yardstick: without it the signer has nothing
	// to hold the node's answer against but the node's own claims about it (#18, see rawdata.go).
	//
	// txID comes back from the signer, not from the node's reply. It is our own hash of the body we
	// verified, and it is read BEFORE the broadcast because that is the only way an ambiguous broadcast
	// can report which transaction it was unsure about.
	signedTx, txID, err := SignTransaction(unsignedTx, privateKeyHex, &TransferIntent{
		OwnerAddress: fromAddress,
		ToAddress:    toAddress,
		AmountSun:    amountSun,
	})
	if err != nil {
		return "", fmt.Errorf("sign TRX tx: %w", err)
	}

	// broadcast
	var result BroadcastResult
	if err := c.post(ctx, "/wallet/broadcasttransaction", signedTx, &result); err != nil {
		if !broadcastMayHaveLanded(err) {
			// The edge answered and rejected the REQUEST — a rate limit, a bad API key, a malformed body.
			// It never reached a node, so this hash cannot exist on-chain and a retry must build a new
			// transaction. Calling this ambiguous would strand every rate-limited transfer for 30 minutes
			// waiting for a hash that was never broadcast.
			return "", fmt.Errorf("broadcast rejected: %w", err)
		}
		// We did not hear back, or the node itself errored after possibly accepting it. The transfer may
		// be propagating right now — say "unknown", not "failed", and hand back the hash so the caller can
		// resolve it against the chain.
		return "", &AmbiguousBroadcastError{TxID: txID, Err: err}
	}
	if !result.Result {
		// The node answered and REFUSED it. That is a real, terminal failure: nothing was broadcast, so
		// this hash will never exist on-chain and a retry must build a NEW transaction.
		return "", fmt.Errorf("broadcast failed: %s", result.Message)
	}

	return txID, nil
}

// broadcastMayHaveLanded reports whether a failed broadcast call could still have reached the network.
//
// Only silence and server-side errors are genuinely unknown. A 4xx is the edge telling us it did not
// forward the request — most importantly 429, which TronGrid does hand out under load, and which we must
// keep treating as a clean, retryable failure rather than a maybe-sent transfer.
func broadcastMayHaveLanded(err error) bool {
	// The node answered 200 and said no. A refusal is a decision, not a partial success: nothing was
	// accepted, so this hash cannot exist on-chain. Named explicitly rather than left to the fallback
	// below, because the fallback's answer ("we do not know") would strand every refused broadcast in
	// the reconciler waiting on a transaction that was never sent.
	var nr *NodeRefusedError
	if errors.As(err, &nr) {
		return false
	}
	var se *HTTPStatusError
	if errors.As(err, &se) {
		return se.StatusCode >= 500 // 5xx: the node may have processed it before failing to answer
	}
	return true // transport failure / unreadable or undecodable reply → we genuinely do not know
}

func (c *Client) get(ctx context.Context, path string, result any) error {
	url := c.rpcURL + path
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("TRON-PRO-API-KEY", c.apiKey)
	req.Header.Set("Accept", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("http get %s: %w", path, err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("read body: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("trongrid %s → %d: %s", path, resp.StatusCode, string(body))
	}

	if err := json.Unmarshal(body, result); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	return nil
}

// HTTPStatusError is a non-200 answer FROM the endpoint. It is distinct from a transport failure, and for
// a broadcast the distinction decides everything: an answer means a node (or its edge) processed the
// request and said no, whereas silence means we never learned what happened.
type HTTPStatusError struct {
	StatusCode int
	Path       string
	Body       string
}

func (e *HTTPStatusError) Error() string {
	return fmt.Sprintf("trongrid %s → %d: %s", e.Path, e.StatusCode, e.Body)
}

// post sends a POST request to the TronGrid API. A non-200 comes back as *HTTPStatusError; a transport
// failure comes back as a wrapped net error. Callers that move money MUST tell those apart.
func (c *Client) post(ctx context.Context, path string, payload, result any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("marshal payload: %w", err)
	}

	url := c.rpcURL + path
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(data))
	if err != nil {
		return fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("TRON-PRO-API-KEY", c.apiKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("http post %s: %w", path, err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("read body: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return &HTTPStatusError{StatusCode: resp.StatusCode, Path: path, Body: string(body)}
	}

	// UseNumber, so that a number decoded into an `any` arrives as the digits the node actually sent
	// rather than as a float64. It matters in exactly one place and that place is the signer: raw_data's
	// amount and expiration land in a map[string]any, and a float64 carries only 53 bits.
	//
	// Typed struct FIELDS are unaffected. `any` fields are not, and there is one among post's callers —
	// blockResponse.Transactions is []any, so its elements now hold json.Number where they held float64.
	// Harmless: GetLatestBlock reads nothing from it but len(). Worth naming rather than waving at,
	// because "this changes nothing for other callers" was the first draft of this sentence and it was
	// not true.
	// 🩸 java-tron reports a REFUSAL as HTTP 200 with an "Error" field, not as a status code.
	//
	// This was silently discarded, and the cost was not cosmetic. `/wallet/createtransaction` refusing
	// for insufficient balance returned 200 + {"Error":"...ContractValidateException..."}, post() said
	// "no error", and the caller handed a body with no raw_data to the signer — which refused with
	// "unsigned transaction has no raw_data object — nothing to verify". True, and about the wrong
	// thing: it reads as a malformed-transaction bug in our own signer when the node was plainly saying
	// "this account cannot afford it". Two stranded creator fees were diagnosed from the wrong end for
	// five days because of this one unchecked field.
	//
	// Checked HERE rather than at each call site so every java-tron endpoint gets it: they all share
	// this convention, and a per-caller check is a check someone forgets on the next endpoint.
	if e := tronErrorField(body); e != "" {
		return &NodeRefusedError{Path: path, Reason: e}
	}

	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	if err := dec.Decode(result); err != nil {
		return fmt.Errorf("decode response: %w", err)
	}
	return nil
}

// NodeRefusedError is java-tron answering 200 and declining to do the thing. It is a DEFINITE refusal —
// nothing was built, nothing was signed, nothing was broadcast — which is what makes it safe for a
// caller to retry with a fresh transaction, and unsafe to treat as "outcome unknown".
type NodeRefusedError struct {
	Path   string
	Reason string
}

func (e *NodeRefusedError) Error() string {
	return fmt.Sprintf("tron node refused %s: %s", e.Path, e.Reason)
}

// tronErrorField extracts java-tron's "Error" field, returning "" when the reply is a normal one.
//
// The value is usually hex-encoded ASCII (the node hexes its exception text); decoded when it plausibly
// is, left alone when it is not, because a readable reason is the entire point of surfacing this.
func tronErrorField(body []byte) string {
	var probe struct {
		Error string `json:"Error"`
	}
	// A body that is not an object, or has no Error key, leaves Error empty — no error either way.
	if err := json.Unmarshal(body, &probe); err != nil || probe.Error == "" {
		return ""
	}
	if decoded, err := hex.DecodeString(probe.Error); err == nil && len(decoded) > 0 && isMostlyPrintable(decoded) {
		return string(decoded)
	}
	return probe.Error
}

func isMostlyPrintable(b []byte) bool {
	for _, c := range b {
		if c < 0x20 || c > 0x7e {
			return false
		}
	}
	return true
}

// ─── Account ──────────────────────────────────────────────────────────────────

// accountResponse is the TronGrid GET /v1/accounts/{address} response.
type accountResponse struct {
	Data []struct {
		Address string `json:"address"`
		Balance int64  `json:"balance"` // TRX in sun
		TRC20   []map[string]string `json:"trc20"`
	} `json:"data"`
	Success bool `json:"success"`
}

// GetTRXBalance returns the TRX balance (in sun) for a TRON address.
func (c *Client) GetTRXBalance(ctx context.Context, address string) (int64, error) {
	var resp accountResponse
	if err := c.get(ctx, "/v1/accounts/"+address, &resp); err != nil {
		return 0, err
	}

	// اگه account activate شده — مستقیم از balance field
	if resp.Success && len(resp.Data) > 0 {
		return resp.Data[0].Balance, nil
	}

	// آدرس activate نشده — از transfer history compute کن
	return c.computeTRXBalanceFromHistory(ctx, address)
}

// computeTRXBalanceFromHistory TRX balance رو از تاریخچه تراکنش‌ها محاسبه میکنه
func (c *Client) computeTRXBalanceFromHistory(ctx context.Context, address string) (int64, error) {
	type trxResp struct {
		Success bool `json:"success"`
		Data    []struct {
			RawData struct {
				Contract []struct {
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
	path := fmt.Sprintf("/v1/accounts/%s/transactions?limit=200", address)
	if err := c.get(ctx, path, &resp); err != nil {
		return 0, err
	}

	var balanceSun int64
	for _, tx := range resp.Data {
		for _, contract := range tx.RawData.Contract {
			if contract.Type != "TransferContract" {
				continue
			}
			v := contract.Parameter.Value
			// آدرس‌ها hex هستن — تبدیل به base58 برای مقایسه
			toBase58 := hexToBase58(v.To)
			ownerBase58 := hexToBase58(v.Owner)
			if toBase58 == address {
				balanceSun += v.Amount
			} else if ownerBase58 == address {
				balanceSun -= v.Amount
			}
		}
	}

	if balanceSun < 0 {
		balanceSun = 0
	}
	return balanceSun, nil
}

// hexToBase58 تبدیل آدرس hex TRON به base58
func hexToBase58(hexAddr string) string {
	hexAddr = strings.TrimPrefix(hexAddr, "0x")
	b, err := hex.DecodeString(hexAddr)
	if err != nil || len(b) != 21 {
		return hexAddr
	}
	h1 := sha256.Sum256(b)
	h2 := sha256.Sum256(h1[:])
	full := append(b, h2[:4]...)

	digits := []int{0}
	for _, byt := range full {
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
	const alpha = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
	result := make([]byte, len(digits))
	for i, d := range digits {
		result[len(digits)-1-i] = alpha[d]
	}
	return string(result)
}

// GetUSDTBalance returns the USDT balance for a TRON address.
// contractAddress: TRC-20 USDT contract (mainnet or testnet).
func (c *Client) GetUSDTBalance(ctx context.Context, address, contractAddress string) (float64, error) {
	var resp accountResponse
	if err := c.get(ctx, "/v1/accounts/"+address, &resp); err != nil {
		return 0, err
	}

	// اگه account activate شده و data داره — از trc20 field بخون
	if resp.Success && len(resp.Data) > 0 {
		for _, trc20 := range resp.Data[0].TRC20 {
			if val, ok := trc20[contractAddress]; ok {
				var raw float64
				fmt.Sscanf(val, "%f", &raw)
				return raw / 1e6, nil
			}
		}
		return 0, nil
	}

	// آدرس activate نشده — balance رو از TRC20 transfer history compute کن
	balance, err := c.computeUSDTBalanceFromHistory(ctx, address, contractAddress)
	if err != nil {
		return 0, nil // اگه خطا داد، 0 برگردون
	}
	return balance, nil
}

// computeUSDTBalanceFromHistory balance رو از تاریخچه تراکنش‌ها محاسبه میکنه
func (c *Client) computeUSDTBalanceFromHistory(ctx context.Context, address, contractAddress string) (float64, error) {
	type trc20Resp struct {
		Success bool `json:"success"`
		Data    []struct {
			From  string `json:"from"`
			To    string `json:"to"`
			Value string `json:"value"`
			Type  string `json:"type"`
		} `json:"data"`
	}

	var resp trc20Resp
	path := fmt.Sprintf("/v1/accounts/%s/transactions/trc20?contract_address=%s&limit=200", address, contractAddress)
	if err := c.get(ctx, path, &resp); err != nil {
		return 0, err
	}

	var balanceSun int64
	for _, tx := range resp.Data {
		if tx.Type != "Transfer" {
			continue
		}
		var val int64
		fmt.Sscanf(tx.Value, "%d", &val)
		if tx.To == address {
			balanceSun += val // دریافتی
		} else if tx.From == address {
			balanceSun -= val // ارسالی
		}
	}

	if balanceSun < 0 {
		balanceSun = 0
	}
	return float64(balanceSun) / 1e6, nil
}

// ─── Block ────────────────────────────────────────────────────────────────────

// blockResponse is the TronGrid POST /wallet/getblockbynum response.
type blockResponse struct {
	BlockID     string `json:"blockID"`
	BlockHeader struct {
		RawData struct {
			Number    int64  `json:"number"`
			Timestamp int64  `json:"timestamp"`
			ParentHash string `json:"parentHash"`
		} `json:"raw_data"`
	} `json:"block_header"`
	Transactions []any `json:"transactions"`
}

// GetLatestBlock returns the latest block info.
func (c *Client) GetLatestBlock(ctx context.Context) (*BlockInfo, error) {
	var resp blockResponse
	if err := c.post(ctx, "/wallet/getnowblock", map[string]any{}, &resp); err != nil {
		return nil, err
	}
	return &BlockInfo{
		Number:     uint64(resp.BlockHeader.RawData.Number),
		Hash:       resp.BlockID,
		ParentHash: resp.BlockHeader.RawData.ParentHash,
		TxCount:    len(resp.Transactions),
		Timestamp:  resp.BlockHeader.RawData.Timestamp,
	}, nil
}

// BlockInfo contains high-level metadata for a TRON block.
type BlockInfo struct {
	Number     uint64 `json:"number"`
	Hash       string `json:"hash"`
	ParentHash string `json:"parent_hash"`
	TxCount    int    `json:"tx_count"`
	Timestamp  int64  `json:"timestamp"`
}

// ─── Transaction ──────────────────────────────────────────────────────────────

// BroadcastResult is returned after broadcasting a signed transaction.
type BroadcastResult struct {
	Result  bool   `json:"result"`
	TxID    string `json:"txid"`
	Message string `json:"message"`
	Code    string `json:"code"`
}

// BroadcastTransaction sends a signed raw transaction to the TRON network.
func (c *Client) BroadcastTransaction(ctx context.Context, signedTx map[string]any) (*BroadcastResult, error) {
	var result BroadcastResult
	if err := c.post(ctx, "/wallet/broadcasttransaction", signedTx, &result); err != nil {
		return nil, err
	}
	if !result.Result {
		return &result, fmt.Errorf("broadcast failed: %s (%s)", result.Message, result.Code)
	}
	return &result, nil
}

// TxInfo holds basic info about a confirmed transaction.
type TxInfo struct {
	ID          string `json:"id"`
	BlockNumber int64  `json:"blockNumber"`
	Fee         int64  `json:"fee"`
	Receipt     struct {
		Result string `json:"result"`
	} `json:"receipt"`
}

// GetTransactionInfo returns confirmation info for a tx hash.
func (c *Client) GetTransactionInfo(ctx context.Context, txHash string) (*TxInfo, error) {
	var result TxInfo
	payload := map[string]string{"value": txHash}
	if err := c.post(ctx, "/wallet/gettransactioninfobyid", payload, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// ─── TRC-20 Transfers ─────────────────────────────────────────────────────────

// TRC20Transfer represents an incoming TRC-20 token transfer.
type TRC20Transfer struct {
	TransactionID string `json:"transaction_id"`
	TokenInfo     struct {
		Symbol   string `json:"symbol"`
		Decimals int    `json:"decimals"`
		Address  string `json:"address"`
	} `json:"token_info"`
	From      string `json:"from"`
	To        string `json:"to"`
	Type      string `json:"type"`
	Value     string `json:"value"`
	BlockTimestamp int64 `json:"block_timestamp"`
}

// trc20TransferResponse is the TronGrid response for TRC-20 transfers.
type trc20TransferResponse struct {
	Data    []TRC20Transfer `json:"data"`
	Success bool            `json:"success"`
	Meta    struct {
		At       int64  `json:"at"`
		PageSize int    `json:"page_size"`
	} `json:"meta"`
}

// GetIncomingUSDTTransfers returns recent incoming USDT transfers for an address.
func (c *Client) GetIncomingUSDTTransfers(ctx context.Context, address, contractAddress string, minTimestamp int64) ([]TRC20Transfer, error) {
	path := fmt.Sprintf(
		"/v1/accounts/%s/transactions/trc20?contract_address=%s&only_to=true&min_timestamp=%d&limit=200",
		address, contractAddress, minTimestamp,
	)
	var resp trc20TransferResponse
	if err := c.get(ctx, path, &resp); err != nil {
		return nil, err
	}
	return resp.Data, nil
}
