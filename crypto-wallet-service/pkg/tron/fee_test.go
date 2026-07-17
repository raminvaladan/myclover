package tron

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The three worlds a TRX transfer can be in, each pinned to a real Nile measurement (see fee.go).
//
// The fake answers exactly what the real node answered — including `{}` for an address that has never
// existed, which is a 200 and not an error. That distinction is the difference between a 0.268 TRX
// transfer and a 1.1 TRX one, so a fake that got it wrong would be testing the wrong chain.

const realChainParams = `{"chainParameter":[
  {"key":"getTransactionFee","value":1000},
  {"key":"getCreateNewAccountFeeInSystemContract","value":1000000},
  {"key":"getCreateAccountFee","value":100000},
  {"key":"getMaxCpuTimeOfOneTx","value":80}
]}`

// feeNode serves the three endpoints the estimator reads. `recipientExists` and the sender's bandwidth
// are what the caller varies.
func feeNode(t *testing.T, recipientExists bool, freeLimit, freeUsed int64, params string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/wallet/getchainparameters":
			_, _ = w.Write([]byte(params))
		case "/wallet/getaccount":
			if !recipientExists {
				_, _ = w.Write([]byte("{}\n")) // exactly what Nile returns for a never-created address
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"address": "TQjaZ9FD473QBTdUzMLmSyoGB6Yz1CGpux", "balance": 309411230})
		case "/wallet/getaccountresource":
			_ = json.NewEncoder(w).Encode(map[string]any{"freeNetLimit": freeLimit, "freeNetUsed": freeUsed})
		default:
			t.Errorf("unexpected call: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

const (
	feeFrom = "TJRabPrwbZy45sbavfcjinPJC18kjpRTv8"
	feeTo   = "TQjaZ9FD473QBTdUzMLmSyoGB6Yz1CGpux"
)

// The prize payouts: plenty of free bandwidth, so the chain charged nothing (receipt.net_usage = 268,
// no `fee` field at all).
func TestFeeIsZeroWhenBandwidthCoversIt(t *testing.T) {
	c := NewClient(feeNode(t, true, 600, 0, realChainParams).URL, "k")
	est, err := c.EstimateTransferFee(context.Background(), feeFrom, feeTo, 1_000_000)
	if err != nil {
		t.Fatalf("estimate: %v", err)
	}
	if est.FeeSun != 0 {
		t.Errorf("600 free bandwidth covers a 268-byte transfer; fee must be 0, got %d sun", est.FeeSun)
	}
	if est.BurnsBandwidth || est.CreatesAccount {
		t.Errorf("nothing should be burned or created here: %+v", est)
	}
}

// Ramin's withdrawal: freeNetUsed 521 of 600, so 79 bytes left against 268 needed → burn.
// The chain charged exactly 268_000 sun.
func TestFeeBurnsBandwidthWhenTheFreeAllowanceIsSpent(t *testing.T) {
	c := NewClient(feeNode(t, true, 600, 521, realChainParams).URL, "k")
	est, err := c.EstimateTransferFee(context.Background(), feeFrom, feeTo, 100_000_000)
	if err != nil {
		t.Fatalf("estimate: %v", err)
	}
	if est.FeeSun != 268_000 {
		t.Errorf("this is the exact case the chain charged 268_000 sun for; got %d", est.FeeSun)
	}
	if !est.BurnsBandwidth {
		t.Error("the sender is out of free bandwidth — say so, it is why they are paying")
	}
	if est.BandwidthFree != 79 {
		t.Errorf("600-521 = 79 bytes left; got %d", est.BandwidthFree)
	}
}

// The 2026-07-13 withdrawal: the recipient did not exist. fee = 1_100_000 = 1 TRX + 0.1 TRX.
func TestFeeIncludesAccountCreationWhenTheRecipientIsNew(t *testing.T) {
	c := NewClient(feeNode(t, false, 600, 0, realChainParams).URL, "k")
	est, err := c.EstimateTransferFee(context.Background(), feeFrom, feeTo, 1_000_000)
	if err != nil {
		t.Fatalf("estimate: %v", err)
	}
	if est.FeeSun != 1_100_000 {
		t.Errorf("creating an account cost exactly 1_100_000 sun on chain; got %d", est.FeeSun)
	}
	if !est.CreatesAccount {
		t.Error("this is the one fee worth explaining to a user — flag it")
	}
	// Bandwidth is irrelevant here: the creation fee is charged regardless of how much the sender has.
	c2 := NewClient(feeNode(t, false, 600, 599, realChainParams).URL, "k")
	est2, _ := c2.EstimateTransferFee(context.Background(), feeFrom, feeTo, 1_000_000)
	if est2.FeeSun != 1_100_000 {
		t.Errorf("an empty sender's bandwidth must not change the creation fee; got %d", est2.FeeSun)
	}
}

// 🩸 The estimator must never invent a price. A chain that does not answer with its parameters is a
// chain we cannot quote — and "we could not ask" is not an answer (P0.7). Reporting 0 here would be
// the most reassuring possible lie: every transfer free, right up until the user's balance says
// otherwise.
func TestFeeRefusesToQuoteWhenTheChainWillNotSayItsPrices(t *testing.T) {
	for name, params := range map[string]string{
		"no parameters at all":      `{"chainParameter":[]}`,
		"bandwidth price missing":   `{"chainParameter":[{"key":"getCreateNewAccountFeeInSystemContract","value":1000000},{"key":"getCreateAccountFee","value":100000}]}`,
		"creation price missing":    `{"chainParameter":[{"key":"getTransactionFee","value":1000}]}`,
		"a price reported as zero":  `{"chainParameter":[{"key":"getTransactionFee","value":0},{"key":"getCreateNewAccountFeeInSystemContract","value":1000000},{"key":"getCreateAccountFee","value":100000}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			c := NewClient(feeNode(t, true, 600, 599, params).URL, "k")
			est, err := c.EstimateTransferFee(context.Background(), feeFrom, feeTo, 1_000_000)
			if err == nil {
				t.Fatalf("quoted a fee of %d sun from a chain that would not state its prices", est.FeeSun)
			}
			if !strings.Contains(err.Error(), "fee parameters") {
				t.Errorf("refused for the wrong reason: %v", err)
			}
		})
	}
}

// A bad address must not reach the node at all.
func TestFeeRejectsAddressesBeforeCallingTheChain(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("the node was called with an invalid address: %s", r.URL.Path)
	}))
	t.Cleanup(srv.Close)
	c := NewClient(srv.URL, "k")

	if _, err := c.EstimateTransferFee(context.Background(), "hello", feeTo, 1); err == nil {
		t.Error("an invalid sender must be refused")
	}
	if _, err := c.EstimateTransferFee(context.Background(), feeFrom, "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u", 1); err == nil {
		t.Error("a checksum-invalid recipient must be refused — the same rule the transfer itself applies")
	}
}
