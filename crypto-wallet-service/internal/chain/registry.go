package chain

import "strings"

// Registry maps a network code (chains.code) to its Adapter, with one marked default (the network this
// single-binding service is bound to at startup). Multi-network selection: callers pass a network code;
// an empty code resolves to the default. Adding EVM/Solana is a matter of Register()-ing more adapters.
type Registry struct {
	adapters map[string]Adapter
	def      string
}

func NewRegistry() *Registry { return &Registry{adapters: make(map[string]Adapter)} }

// Register adds an adapter under its Network() code. The first registered (or any marked isDefault)
// becomes the default network resolved for empty requests.
func (r *Registry) Register(a Adapter, isDefault bool) {
	r.adapters[a.Network()] = a
	if isDefault || r.def == "" {
		r.def = a.Network()
	}
}

// Get resolves the adapter for a network code; an empty/blank code → the default network.
func (r *Registry) Get(network string) (Adapter, bool) {
	network = strings.TrimSpace(network)
	if network == "" {
		network = r.def
	}
	a, ok := r.adapters[network]
	return a, ok
}

// Default returns the default (bound) network's adapter, or nil if none registered.
func (r *Registry) Default() Adapter {
	a, _ := r.Get("")
	return a
}

// Networks lists the registered network codes.
func (r *Registry) Networks() []string {
	out := make([]string, 0, len(r.adapters))
	for k := range r.adapters {
		out = append(out, k)
	}
	return out
}
