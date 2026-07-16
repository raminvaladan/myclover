package service

import (
	"context"
	"fmt"
	"testing"

	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/internal/domain"
	"github.com/yourusername/crypto-wallet-service/pkg/logger"
)

// fakeWalletRepo is an in-memory WalletRepository — enough for GetPrivateKey, which
// only reads a wallet back by id.
type fakeWalletRepo struct {
	wallets map[string]*domain.Wallet
}

func newFakeWalletRepo() *fakeWalletRepo {
	return &fakeWalletRepo{wallets: map[string]*domain.Wallet{}}
}

func (f *fakeWalletRepo) Create(_ context.Context, w *domain.Wallet) error {
	f.wallets[w.ID.String()] = w
	return nil
}

func (f *fakeWalletRepo) GetByID(_ context.Context, id string) (*domain.Wallet, error) {
	w, ok := f.wallets[id]
	if !ok {
		return nil, fmt.Errorf("wallet %s not found", id)
	}
	return w, nil
}

func (f *fakeWalletRepo) Update(_ context.Context, w *domain.Wallet) error {
	f.wallets[w.ID.String()] = w
	return nil
}

func (f *fakeWalletRepo) ListByUserID(_ context.Context, userID string, _ domain.Pagination) ([]domain.Wallet, int64, error) {
	out := []domain.Wallet{}
	for _, w := range f.wallets {
		if w.UserID == userID {
			out = append(out, *w)
		}
	}
	return out, int64(len(out)), nil
}

func newTestConfig() *config.Config {
	return &config.Config{
		Security: config.SecurityConfig{
			JWTSecret:          "test-secret",
			EncryptionKey:      "test-encryption-key-32-bytes!!!!",
			MnemonicPassphrase: "test-passphrase",
		},
	}
}

func TestCreateWallet(t *testing.T) {
	l := logger.NewTestLogger()
	svc := NewWalletService(newTestConfig(), l)
	ctx := context.Background()

	wallet, err := svc.CreateWallet(ctx, "test-user", CoinTypeTRON, "")
	if err != nil {
		t.Fatalf("CreateWallet failed: %v", err)
	}

	if wallet.ID.String() == "" {
		t.Error("Wallet ID should not be empty")
	}

	if wallet.UserID != "test-user" {
		t.Errorf("Expected user_id 'test-user', got '%s'", wallet.UserID)
	}

	if wallet.CoinType != CoinTypeTRON {
		t.Errorf("Expected coin_type %d, got %d", CoinTypeTRON, wallet.CoinType)
	}

	if wallet.EncryptedSeed == "" {
		t.Error("EncryptedSeed should not be empty")
	}
}

// The BIP39 passphrase feeds seed derivation, so running on a different one silently
// re-derives a different address set: the key would sign for an address the wallet
// does not own, and the transfer would go out from an address holding nothing.
// GetPrivateKey must refuse such a key rather than return a plausible, wrong one.
func TestGetPrivateKeyRejectsPassphraseDrift(t *testing.T) {
	l := logger.NewTestLogger()
	repo := newFakeWalletRepo()
	ctx := context.Background()

	svc := NewWalletService(newTestConfig(), l).WithRepositories(repo, nil)
	wallet, err := svc.CreateWallet(ctx, "test-user", CoinTypeTRON, "")
	if err != nil {
		t.Fatalf("CreateWallet failed: %v", err)
	}

	// Baseline: the passphrase the wallet was created under still yields its key.
	if _, err := svc.GetPrivateKey(ctx, wallet.ID.String(), uint32(wallet.HDIndex)); err != nil {
		t.Fatalf("GetPrivateKey with the original passphrase failed: %v", err)
	}

	// Every way the passphrase can drift under us: an emptied config.yaml (the
	// original landmine — bip39.NewSeed(mnemonic, "") derives a valid-looking but
	// unrelated address set), or a stale/wrong value from either source.
	for name, passphrase := range map[string]string{
		"emptied config": "",
		"changed value":  "a-different-passphrase",
	} {
		t.Run(name, func(t *testing.T) {
			drifted := newTestConfig()
			drifted.Security.MnemonicPassphrase = passphrase
			driftedSvc := NewWalletService(drifted, l).WithRepositories(repo, nil)

			if _, err := driftedSvc.GetPrivateKey(ctx, wallet.ID.String(), uint32(wallet.HDIndex)); err == nil {
				t.Fatal("GetPrivateKey returned a key derived under a drifted passphrase — it must refuse")
			}
		})
	}
}

func TestGetWalletsByUser(t *testing.T) {
	l := logger.NewTestLogger()
	svc := NewWalletService(newTestConfig(), l)
	ctx := context.Background()

	wallets, err := svc.GetWalletsByUser(ctx, "test-user")
	if err != nil {
		t.Fatalf("GetWalletsByUser failed: %v", err)
	}

	if wallets == nil {
		t.Error("Wallets should not be nil")
	}
}

func TestGetWalletBalance(t *testing.T) {
	l := logger.NewTestLogger()
	svc := NewWalletService(newTestConfig(), l)
	ctx := context.Background()

	balance, err := svc.GetWalletBalance(ctx, "test-wallet-id")
	if err != nil {
		t.Fatalf("GetWalletBalance failed: %v", err)
	}

	if balance != "0" {
		t.Errorf("Expected balance '0', got '%s'", balance)
	}
}
