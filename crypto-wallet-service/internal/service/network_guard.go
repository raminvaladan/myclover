package service

import (
	"context"
	"sync"
	"time"

	"go.uber.org/zap"
)

// NetworkGuard enforces the network-switcher's safety rule: the wallet service binds its
// TRON client to ONE network at startup (the active flag) and must never serve data or
// move funds for a different network.
//
// The switch is restart-based, so if an admin flips platform_settings.current_network
// while this service is running, the service keeps operating on its OLD network until it
// is restarted. The guard polls the flag and, on a confirmed mismatch, lets the HTTP
// layer block on-chain ops — making the flip→restart window fail-safe: it serves NEITHER
// network's data on a mismatch rather than silently serving the wrong (e.g. testnet) one.
type NetworkGuard struct {
	bound    string                                // network bound at startup ("nile" | "mainnet")
	readFlag func(context.Context) (string, error) // reads platform_settings.current_network
	logger   *zap.Logger

	mu     sync.RWMutex
	active string // last successfully-read flag value
}

// NewNetworkGuard starts un-mismatched (active == bound) so a missing DB never blocks.
func NewNetworkGuard(bound string, readFlag func(context.Context) (string, error), logger *zap.Logger) *NetworkGuard {
	return &NetworkGuard{bound: bound, active: bound, readFlag: readFlag, logger: logger}
}

// Start refreshes immediately, then every 15s until ctx is cancelled.
func (g *NetworkGuard) Start(ctx context.Context) {
	g.refresh(ctx)
	go func() {
		t := time.NewTicker(15 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				g.refresh(ctx)
			}
		}
	}()
}

func (g *NetworkGuard) refresh(ctx context.Context) {
	c, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	net, err := g.readFlag(c)
	if err != nil || net == "" {
		// Keep the last known value — a transient DB blip must never flip the service
		// into "blocked". Only a CONFIRMED mismatch blocks on-chain ops.
		return
	}
	g.mu.Lock()
	prev := g.active
	g.active = net
	g.mu.Unlock()
	switch {
	case net != g.bound && prev == g.bound:
		g.logger.Warn("active network now differs from bound network — on-chain ops blocked until this service is restarted",
			zap.String("bound", g.bound), zap.String("active", net))
	case net == g.bound && prev != g.bound:
		g.logger.Info("active network matches bound network again", zap.String("network", net))
	}
}

// Mismatch reports whether the active flag differs from the network bound at startup.
func (g *NetworkGuard) Mismatch() (mismatched bool, bound string, active string) {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.active != g.bound, g.bound, g.active
}
