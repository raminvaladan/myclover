package service

import (
	"context"
	"testing"

	"github.com/yourusername/crypto-wallet-service/internal/config"
	"github.com/yourusername/crypto-wallet-service/pkg/logger"
)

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
