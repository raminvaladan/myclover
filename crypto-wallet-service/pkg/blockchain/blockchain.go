package blockchain

import (
	"context"
	"fmt"
)

// Client handles TRON blockchain operations via TronGrid API.
// TODO: replace stub methods with real TronGrid HTTP calls.
type Client struct {
	rpcURL  string
	chainID int64
	network string
}

// NewClient creates a new blockchain client.
func NewClient(rpcURL string, chainID int64, network string) *Client {
	return &Client{
		rpcURL:  rpcURL,
		chainID: chainID,
		network: network,
	}
}

// GetBalance returns the USDT balance of a TRON address.
// TODO: implement via TronGrid GET /v1/accounts/{address}
func (c *Client) GetBalance(_ context.Context, address, _ string) (float64, error) {
	if address == "" {
		return 0, fmt.Errorf("address cannot be empty")
	}
	// stub
	return 0, nil
}

// Transfer signs and broadcasts a USDT TRC-20 transfer.
// TODO: implement via gotron-sdk
func (c *Client) Transfer(_ context.Context, _, toAddress string, amount float64, _ string) (string, error) {
	if toAddress == "" {
		return "", fmt.Errorf("toAddress cannot be empty")
	}
	if amount <= 0 {
		return "", fmt.Errorf("amount must be positive")
	}
	// stub
	return "", fmt.Errorf("not implemented: TronGrid integration pending")
}
