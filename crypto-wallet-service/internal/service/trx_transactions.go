package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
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
	Timestamp int64   `json:"timestamp"`
}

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

// GetTRXTransactions لیست تراکنش‌های TRX یه آدرس رو از blockchain میگیره
func (s *BlockchainService) GetTRXTransactions(ctx context.Context, address string) ([]TRXTransaction, error) {
	type trxResp struct {
		Success bool `json:"success"`
		Data    []struct {
			TxID    string `json:"txID"`
			RawData struct {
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
	path := "/v1/accounts/" + address + "/transactions?limit=50&order_by=block_timestamp,desc"
	if err := s.client.GetRaw(ctx, path, &resp); err != nil {
		return nil, err
	}

	var result []TRXTransaction
	for _, tx := range resp.Data {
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
				TxHash:    tx.TxID,
				Type:      txType,
				Amount:    amountTRX,
				AmountSun: amountSun,
				From:      fromBase58,
				To:        toBase58,
				Timestamp: tx.RawData.Timestamp,
			})
		}
	}

	return result, nil
}
