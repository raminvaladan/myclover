package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/pkg/logger"
)

// What the chain says a transfer did, read through real TronGrid response shapes.
//
// The bug these lock down: the old check measured only block depth and never read the receipt, so a
// transfer that reverted sat in a block, counted as deep, and was booked as money delivered. The
// opposite mistake is just as expensive — a plain native TRX transfer has NO receipt.result at all, so
// demanding "SUCCESS" would reject every real payout. Both directions are covered here.

// fakeTronGrid serves canned /wallet/gettransactioninfobyid + /wallet/getnowblock responses.
func fakeTronGrid(t *testing.T, headBlock int64, txInfo string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/wallet/gettransactioninfobyid":
			_, _ = w.Write([]byte(txInfo))
		case "/wallet/getnowblock":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"blockID":     "0000head",
				"block_header": map[string]any{"raw_data": map[string]any{"number": headBlock}},
			})
		default:
			t.Errorf("unexpected TronGrid call: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func outcomeFor(t *testing.T, headBlock int64, txInfo string) TxOutcome {
	t.Helper()
	srv := fakeTronGrid(t, headBlock, txInfo)
	cfg := &config.Config{}
	cfg.Tron.RPCURL = srv.URL
	cfg.Tron.Confirmations = 19
	svc := NewBlockchainService(cfg, logger.NewTestLogger())

	got, err := svc.GetTransactionOutcome(context.Background(), "abc123")
	if err != nil {
		t.Fatalf("GetTransactionOutcome: %v", err)
	}
	return got
}

func TestGetTransactionOutcome(t *testing.T) {
	cases := []struct {
		name      string
		headBlock int64
		txInfo    string
		want      TxOutcome
	}{
		{
			// A plain TRX transfer: TronGrid returns no receipt.result for these. This is the shape of
			// every prize payout on the native-only path — it MUST read as success.
			name:      "native transfer, deep, no receipt.result",
			headBlock: 1000,
			txInfo:    `{"id":"abc123","blockNumber":900,"fee":1100,"receipt":{"net_usage":268}}`,
			want:      TxSuccess,
		},
		{
			name:      "contract call, deep, receipt SUCCESS",
			headBlock: 1000,
			txInfo:    `{"id":"abc123","blockNumber":900,"receipt":{"result":"SUCCESS"}}`,
			want:      TxSuccess,
		},
		{
			// THE bug: in a block, buried far deeper than the threshold — the old code called this
			// confirmed and recorded the prize as paid. Nothing moved.
			name:      "REVERT, deep enough to have fooled the old depth-only check",
			headBlock: 1000,
			txInfo:    `{"id":"abc123","blockNumber":900,"receipt":{"result":"REVERT"}}`,
			want:      TxReverted,
		},
		{
			name:      "OUT_OF_ENERGY is equally terminal",
			headBlock: 1000,
			txInfo:    `{"id":"abc123","blockNumber":900,"receipt":{"result":"OUT_OF_ENERGY"}}`,
			want:      TxReverted,
		},
		{
			// Dropped or still in the mempool — gettransactioninfobyid returns {} for both.
			name:      "not mined — empty response",
			headBlock: 1000,
			txInfo:    `{}`,
			want:      TxPending,
		},
		{
			name:      "mined but not yet deep enough",
			headBlock: 1000,
			txInfo:    `{"id":"abc123","blockNumber":990,"receipt":{"result":"SUCCESS"}}`,
			want:      TxPending,
		},
		{
			// A revert is terminal the moment it lands: waiting for depth on a transfer that moved
			// nothing would just delay the retry.
			name:      "REVERT is terminal even before it is deep",
			headBlock: 1000,
			txInfo:    `{"id":"abc123","blockNumber":999,"receipt":{"result":"REVERT"}}`,
			want:      TxReverted,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := outcomeFor(t, tc.headBlock, tc.txInfo); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

// IsTransactionConfirmed is what the pending-tx poller used to call; a reverted transfer must never
// come back as confirmed through it either.
func TestIsTransactionConfirmedRejectsReverted(t *testing.T) {
	srv := fakeTronGrid(t, 1000, `{"id":"abc123","blockNumber":900,"receipt":{"result":"REVERT"}}`)
	cfg := &config.Config{}
	cfg.Tron.RPCURL = srv.URL
	cfg.Tron.Confirmations = 19
	svc := NewBlockchainService(cfg, logger.NewTestLogger())

	confirmed, err := svc.IsTransactionConfirmed(context.Background(), "abc123")
	if err != nil {
		t.Fatalf("IsTransactionConfirmed: %v", err)
	}
	if confirmed {
		t.Fatal("a reverted transaction reported as confirmed — this is the bug that books unpaid prizes as paid")
	}
}
