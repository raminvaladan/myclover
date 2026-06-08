package tron

import (
	"context"
	"encoding/hex"
	"fmt"
	"math/big"

	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/ecdsa"
)

// USDTDecimals is the number of decimal places for USDT TRC-20.
const USDTDecimals = 6

// USDTToSun converts a USDT amount (e.g. 10.5) to the smallest unit (sun-equivalent).
func USDTToSun(amount float64) int64 {
	f := new(big.Float).SetFloat64(amount)
	f.Mul(f, new(big.Float).SetFloat64(1e6))
	result, _ := f.Int64()
	return result
}

// SunToUSDT converts sun-equivalent back to USDT float.
func SunToUSDT(sun int64) float64 {
	return float64(sun) / 1e6
}

// TransferRequest holds the parameters for a USDT TRC-20 transfer.
type TransferRequest struct {
	FromAddress     string
	ToAddress       string
	AmountUSDT      float64
	ContractAddress string  // USDT TRC-20 contract
	PrivateKeyHex   string  // hex-encoded private key of sender
	FeeLimit        int64   // TRX fee limit in sun (default: 15_000_000 = 15 TRX)
}

// TransferResult holds the result of a broadcast.
type TransferResult struct {
	TxHash  string
	Success bool
	Message string
}

// buildTRC20TransferData builds the ABI-encoded data for a TRC-20 transfer(address,uint256).
func buildTRC20TransferData(toAddress string, amount int64) (string, error) {
	// Function selector: keccak256("transfer(address,uint256)")[:4]
	// = a9059cbb
	selector := "a9059cbb"

	// Decode TRON base58 address to hex (20 bytes)
	toBytes, err := tronAddressToBytes(toAddress)
	if err != nil {
		return "", fmt.Errorf("invalid to address: %w", err)
	}

	// ABI encode: pad address to 32 bytes
	addrPadded := fmt.Sprintf("%064x", toBytes)

	// ABI encode: amount as uint256 (32 bytes)
	amountHex := fmt.Sprintf("%064x", amount)

	return selector + addrPadded + amountHex, nil
}

// tronAddressToBytes decodes a TRON base58 address to 20-byte raw address.
func tronAddressToBytes(addr string) ([]byte, error) {
	decoded := base58Decode(addr)
	if len(decoded) < 21 {
		return nil, fmt.Errorf("invalid TRON address length")
	}
	// decoded[0] = 0x41 (prefix), decoded[1:21] = 20-byte address, last 4 = checksum
	raw := decoded[1:21]
	return raw, nil
}

// base58Decode decodes a base58-encoded string.
func base58Decode(s string) []byte {
	alphabetMap := make(map[byte]int)
	for i, c := range base58Alphabet {
		alphabetMap[byte(c)] = i
	}

	result := make([]byte, 0, len(s))
	for _, c := range []byte(s) {
		val, ok := alphabetMap[c]
		if !ok {
			return nil
		}
		carry := val
		for i := 0; i < len(result); i++ {
			carry += 58 * int(result[i])
			result[i] = byte(carry & 0xff)
			carry >>= 8
		}
		for carry > 0 {
			result = append(result, byte(carry&0xff))
			carry >>= 8
		}
	}

	// Count leading '1's (= 0 bytes)
	for _, c := range s {
		if c != '1' {
			break
		}
		result = append(result, 0)
	}

	// Reverse
	for i, j := 0, len(result)-1; i < j; i, j = i+1, j-1 {
		result[i], result[j] = result[j], result[i]
	}
	return result
}

// BuildTRC20TransferTx builds an unsigned TRC-20 transfer transaction via TronGrid.
func (c *Client) BuildTRC20TransferTx(ctx context.Context, req *TransferRequest) (map[string]any, error) {
	if req.FeeLimit == 0 {
		req.FeeLimit = 15_000_000 // 15 TRX default
	}

	data, err := buildTRC20TransferData(req.ToAddress, USDTToSun(req.AmountUSDT))
	if err != nil {
		return nil, err
	}

	payload := map[string]any{
		"owner_address":     req.FromAddress,
		"contract_address":  req.ContractAddress,
		"function_selector": "transfer(address,uint256)",
		"parameter":         data[8:], // strip 4-byte selector
		"fee_limit":         req.FeeLimit,
		"call_value":        0,
		"visible":           true,
	}

	var result map[string]any
	if err := c.post(ctx, "/wallet/triggersmartcontract", payload, &result); err != nil {
		return nil, fmt.Errorf("build tx: %w", err)
	}

	// TronGrid wraps the tx in result.transaction
	txRaw, ok := result["transaction"].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("unexpected response format from TronGrid")
	}
	return txRaw, nil
}

// SignTransaction signs a raw unsigned TRON transaction with a private key.
func SignTransaction(unsignedTx map[string]any, privateKeyHex string) (map[string]any, error) {
	// Get txID (the hash to sign)
	txID, ok := unsignedTx["txID"].(string)
	if !ok {
		return nil, fmt.Errorf("missing txID in unsigned transaction")
	}

	txBytes, err := hex.DecodeString(txID)
	if err != nil {
		return nil, fmt.Errorf("decode txID: %w", err)
	}

	privKeyBytes, err := hex.DecodeString(privateKeyHex)
	if err != nil {
		return nil, fmt.Errorf("decode private key: %w", err)
	}
	// Wipe the raw private-key bytes once signing is done (defense in depth —
	// limits how long key material lingers on the heap after use).
	defer func() {
		for i := range privKeyBytes {
			privKeyBytes[i] = 0
		}
	}()

	privKey, _ := btcec.PrivKeyFromBytes(privKeyBytes)

	sig, err := ecdsa.SignCompact(privKey, txBytes, false)
	if err != nil {
		return nil, fmt.Errorf("sign transaction: %w", err)
	}

	// TRON expects the signature without the recovery byte prefix
	// SignCompact returns [recovery_byte][R][S] — TRON wants [R][S][V]
	r := sig[1:33]
	s := sig[33:65]
	v := sig[0] - 27

	tronSig := make([]byte, 65)
	copy(tronSig[0:32], r)
	copy(tronSig[32:64], s)
	tronSig[64] = v

	signedTx := make(map[string]any)
	for k, val := range unsignedTx {
		signedTx[k] = val
	}
	signedTx["signature"] = []string{hex.EncodeToString(tronSig)}

	return signedTx, nil
}

// TransferUSDT builds, signs, and broadcasts a USDT transfer in one call.
func (c *Client) TransferUSDT(ctx context.Context, req *TransferRequest) (*TransferResult, error) {
	if !IsTronAddress(req.ToAddress) {
		return nil, fmt.Errorf("invalid TRON address: %s", req.ToAddress)
	}
	if req.AmountUSDT <= 0 {
		return nil, fmt.Errorf("amount must be positive")
	}

	// 1. Build unsigned tx
	unsignedTx, err := c.BuildTRC20TransferTx(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("build tx: %w", err)
	}

	// 2. Sign
	signedTx, err := SignTransaction(unsignedTx, req.PrivateKeyHex)
	if err != nil {
		return nil, fmt.Errorf("sign tx: %w", err)
	}

	// 3. Broadcast
	result, err := c.BroadcastTransaction(ctx, signedTx)
	if err != nil {
		return nil, fmt.Errorf("broadcast: %w", err)
	}

	return &TransferResult{
		TxHash:  result.TxID,
		Success: result.Result,
		Message: result.Message,
	}, nil
}
