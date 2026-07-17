package tron

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"time"
)

// ── The signer's yardstick (finding #18) ─────────────────────────────────────
//
// The signer used to take the `txID` TronGrid handed back and sign it, unread. A custodial signer has
// exactly one rule — it signs only what it can itself account for — and that broke it: the hash came
// from the same party as the transaction, so nothing connected the two. The audit proved it
// empirically, signing "pay 5000 to attacker" while the transaction on display said "pay 5 to winner".
//
// 🔬 PROBED ON NILE 2026-07-17, because the fix depends on it and the answer is NOT what the finding
// assumed: /wallet/broadcasttransaction ignores BOTH `txID` and `raw_data_hex` in the request. It
// rebuilds the transaction from the `raw_data` JSON and hashes that. (Proof: a broadcast carrying
// raw_data from tx1 but raw_data_hex + txID from tx2 came back reporting tx1's hash, and recovered the
// signer address byte-identically to the control that sent tx1's own raw_data_hex — changing
// raw_data_hex had no effect at all.)
//
// So `raw_data` IS the transaction, and the check the finding asks for — does txID hash raw_data_hex —
// would have compared two fields the network never reads. Two things have to be true instead:
//
//  1. the raw_data says what WE asked for: one TransferContract, our owner, our recipient, our amount;
//  2. the digest we put a signature on is the digest of exactly that raw_data.
//
// Both are needed, and neither is sufficient. Without (1), a hostile node hands us a self-consistent
// "pay everything to me" and the hash check passes. Without (2), it hands us an honest-looking raw_data
// beside a txID that hashes a different transaction — we sign, it drops our broadcast and sends the
// other one carrying our signature.
//
// We therefore re-serialise raw_data to protobuf ourselves and sign OUR OWN bytes' hash. Nothing the
// node says about the transaction's identity is trusted; the node keeps exactly one job, telling us
// which block to reference.

// transferContractTypeURL is the only google.protobuf.Any type this signer will sign.
const transferContractTypeURL = "type.googleapis.com/protocol.TransferContract"

// contractTypeTransfer is protocol.Transaction.Contract.ContractType.TransferContract.
const contractTypeTransfer = 1

// maxExpirationWindow bounds how long a transaction we sign stays broadcastable, measured as the node
// declares it: expiration minus the transaction's own timestamp.
//
// 🎯 WHAT THIS IS. Phase 3's withdrawal reservation rests on an assumption nothing had ever checked.
// claim_withdrawal stops counting a withdrawal as in-flight after p_settle_seconds (180s), because a
// TRON transaction is supposed to be provably mined-or-dead by then. This is the tripwire on the term
// of that budget that TRON, not we, decides: if TRON's expiration window ever grows, transfers stop
// with a message naming the reservation, instead of the reservation quietly ceasing to mean anything.
//
// 🩸 60s IS THE WHOLE ALLOWANCE, and the first draft of this said 120s "because 60 + 120 = the full
// 180s". Read the migration (20260717130000_claim_withdrawal.sql) — 180 is THREE 60s terms, not two:
// 60s to reach the signer, 60s of expiration, and 60s for inclusion plus TronGrid's view catching up.
// It says so in as many words, and adds "it is a budget, not a budget with headroom; be honest about
// that before shaving it." The 120 shaved it: it spent the inclusion term, so the tripwire was
// calibrated to wave through a window exactly double what the reservation can survive — set to permit
// the thing it exists to catch. There is no headroom to give it, and that is the point.
//
// 60s is also TRON's own number, so this is tight by arithmetic rather than by taste. The node builds
// `expiration` from the REFERENCE BLOCK, not from `timestamp`: expiration = refBlockTime + 60_000,
// where block times are whole seconds 3s apart. So the window is 60_000 minus the age of the head
// block, and it lands in (57_000, 60_000] — which is exactly what was measured on Nile 2026-07-17:
// 57.1 / 57.1 / 58.1 / 58.2 / 59.4 / 59.6 / 59.7s across seven builds (and goldenVisibleTrue in
// rawdata_test.go carries 57_066 ms of it). Two builds 1.5s apart returned the SAME expiration, and
// consecutive expirations stepped by exactly 3000 ms — the block clock, visible in the data. An honest
// node cannot exceed 60_000; anything that does is the thing this is watching for.
//
// 🩸 WHAT IT IS NOT: a defence against a hostile node. A compromised TronGrid would move the timestamp
// up with the expiration and this check would see an ordinary window. Not worth closing here, because
// the same attacker owns a far shorter path: claim_withdrawal's p_chain_balance is *the balance
// TronGrid told us*. A node willing to lie about expiration would report a bigger balance and skip the
// race entirely. What stands between a hostile node and our money is the content check above — it
// cannot make us sign a payment we did not ask for, whatever it says about the timing.
//
// ⚠️ NOT measured against our own clock, though the first draft did exactly that, reasoning that
// bounding a node-supplied number by a node-supplied number proves nothing. The reasoning was sound and
// the code was still wrong: the machine that wrote it was 154 SECONDS behind the chain (the head block,
// at most ~3s old, read 152.2s ahead of time.Now()), so a bound against local time refused every honest
// transfer on the first live probe. A control that depends on the signer's clock being right fails on
// any box with drifting NTP — and it fails closed on HONEST traffic, which is an outage, while the
// attack it reached for stays open anyway.
const maxExpirationWindow = 60 * time.Second

// TransferIntent is what the CALLER asked for. It is the yardstick the signer holds the node's answer
// against — without it "verify the transaction" has no meaning, because there is nothing to verify it
// against but the transaction itself.
type TransferIntent struct {
	OwnerAddress string // base58 or 41-prefixed hex
	ToAddress    string // base58 or 41-prefixed hex
	AmountSun    int64
}

// The exact set of fields this signer understands at each level of raw_data, and therefore the exact
// set it can re-serialise. Verified against Nile 2026-07-17: /wallet/createtransaction returns these
// and nothing else, for both visible:true and visible:false.
//
// The allow-list is a control, not a convenience. A field we do not encode is a field that changes the
// transaction the network executes while leaving our digest unchanged — so an unknown key must stop the
// signature, not be skipped. If TRON ever adds one, every transfer fails loudly and someone reads this
// comment; that is the correct direction for a signer to break.
//
// 🩸 It used to check ONLY the top level, while saying all of the above. A reviewer walked
// `Permission_id` — TRON's multisig permission selector, i.e. precisely "a field we do not encode that
// changes what the network executes" — into `contract[0]` and got a signature, digest unchanged. It
// fails closed in the end (java-tron re-serialises the field, so our signature does not validate and
// the broadcast is refused), but the residue is real: the txID SignTransaction returns is then not the
// hash of what was broadcast, and that value is what AmbiguousBroadcastError hands the reconciler to
// resolve against the chain. Below raw_data, the signer was signing what it could not account for —
// which is the one thing this file exists to stop.
var (
	rawDataKeys  = map[string]bool{"ref_block_bytes": true, "ref_block_hash": true, "expiration": true, "contract": true, "timestamp": true}
	contractKeys = map[string]bool{"type": true, "parameter": true}
	paramKeys    = map[string]bool{"type_url": true, "value": true}
	valueKeys    = map[string]bool{"owner_address": true, "to_address": true, "amount": true}
)

// refuseUnknownKeys stops the signature on any field this signer would not carry into its own encoding.
func refuseUnknownKeys(m map[string]any, allowed map[string]bool, where string) error {
	for k := range m {
		if !allowed[k] {
			return fmt.Errorf("%s carries an unknown field %q: refusing to sign a transaction this signer cannot fully account for", where, k)
		}
	}
	return nil
}

// VerifyAndHashRawData checks that unsignedTx describes exactly the transfer `intent` asked for, and
// returns the digest of the transaction body as WE serialise it — the only digest that may be signed.
func VerifyAndHashRawData(unsignedTx map[string]any, intent *TransferIntent) ([]byte, error) {
	if intent == nil {
		return nil, fmt.Errorf("no transfer intent: refusing to sign a transaction with nothing to check it against")
	}

	rawData, ok := unsignedTx["raw_data"].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("unsigned transaction has no raw_data object — nothing to verify")
	}
	if err := refuseUnknownKeys(rawData, rawDataKeys, "raw_data"); err != nil {
		return nil, err
	}

	// ── the body says what we asked for ──
	contracts, ok := rawData["contract"].([]any)
	if !ok || len(contracts) != 1 {
		// Exactly one. A transaction may legally carry more, and every extra one would move money we
		// never authorised while riding the same signature.
		return nil, fmt.Errorf("raw_data must carry exactly one contract, found %d", len(contracts))
	}
	contract, ok := contracts[0].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("raw_data.contract[0] is not an object")
	}
	if err := refuseUnknownKeys(contract, contractKeys, "raw_data.contract[0]"); err != nil {
		return nil, err
	}
	if t, _ := contract["type"].(string); t != "TransferContract" {
		return nil, fmt.Errorf("this signer signs native TRX transfers only, got contract type %q", t)
	}
	parameter, ok := contract["parameter"].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("raw_data.contract[0].parameter is not an object")
	}
	if err := refuseUnknownKeys(parameter, paramKeys, "raw_data.contract[0].parameter"); err != nil {
		return nil, err
	}
	typeURL, _ := parameter["type_url"].(string)
	if typeURL != transferContractTypeURL {
		// The type_url is what the node deserialises the parameter AS. A TransferContract label over a
		// different type_url is a different contract.
		return nil, fmt.Errorf("unexpected parameter type_url %q, want %q", typeURL, transferContractTypeURL)
	}
	value, ok := parameter["value"].(map[string]any)
	if !ok {
		return nil, fmt.Errorf("raw_data.contract[0].parameter.value is not an object")
	}
	if err := refuseUnknownKeys(value, valueKeys, "raw_data.contract[0].parameter.value"); err != nil {
		return nil, err
	}

	owner, err := addressField(value, "owner_address")
	if err != nil {
		return nil, err
	}
	to, err := addressField(value, "to_address")
	if err != nil {
		return nil, err
	}
	amount, err := int64Field(value, "amount")
	if err != nil {
		return nil, err
	}

	wantOwner, err := DecodeTronAddress(intent.OwnerAddress)
	if err != nil {
		return nil, fmt.Errorf("intent owner address: %w", err)
	}
	wantTo, err := DecodeTronAddress(intent.ToAddress)
	if err != nil {
		return nil, fmt.Errorf("intent recipient address: %w", err)
	}
	// Compared as decoded bytes, not as strings: the node may answer in base58 or in 41-hex, and those
	// are the same address. Only the bytes it will actually execute against are worth comparing.
	if !bytesEqual(owner, wantOwner) {
		return nil, fmt.Errorf("the node's transaction spends from %s, we asked to spend from %s — refusing to sign",
			EncodeTronAddress(owner), intent.OwnerAddress)
	}
	if !bytesEqual(to, wantTo) {
		return nil, fmt.Errorf("the node's transaction pays %s, we asked to pay %s — refusing to sign",
			EncodeTronAddress(to), intent.ToAddress)
	}
	if amount != intent.AmountSun {
		return nil, fmt.Errorf("the node's transaction sends %d sun, we asked to send %d — refusing to sign",
			amount, intent.AmountSun)
	}

	// ── the transaction dies when we expect it to ──
	expiration, err := int64Field(rawData, "expiration")
	if err != nil {
		return nil, err
	}
	timestamp, err := int64Field(rawData, "timestamp")
	if err != nil {
		return nil, err
	}
	// No "has it already expired?" check — that is the network's question, the network answers it
	// plainly (probed: an expired transaction comes back TRANSACTION_EXPIRATION_ERROR, before any fee),
	// and asking it locally would only add our clock's opinion to a decision that does not need it.
	//
	// 🩸 The window is computed in integer milliseconds, and both operands are bounded BEFORE the
	// subtraction. The obvious spelling — `time.Duration(expiration-timestamp) * time.Millisecond` —
	// was what shipped first and it was wrong twice over. time.Duration counts NANOSECONDS, so the
	// multiply by 1e6 overflows int64 for a large window and WRAPS: a window of 2^58 ms computes as
	// exactly 0s and walks past a `> 120s` check, which is how a reviewer got a signature for a
	// transaction broadcastable for nine million years. And the subtraction wraps on its own — the
	// pair (MaxInt64, MinInt64) yields −1, a window of minus one millisecond, which passes any upper
	// bound. Neither is reachable through a real node (java-tron caps expiration at head+24h, eleven
	// orders of magnitude below the overflow), and both make the ONLY guard on Phase 3's reservation
	// budget unable to fail for the largest inputs it can be handed. A check that cannot fail there is
	// not measuring anything there.
	if timestamp <= 0 || expiration <= 0 {
		return nil, fmt.Errorf("raw_data timestamps must be positive milliseconds since the epoch, got timestamp=%d expiration=%d", timestamp, expiration)
	}
	if expiration < timestamp {
		return nil, fmt.Errorf("the node dated this transaction to expire (%d) before it was created (%d)", expiration, timestamp)
	}
	// Safe now: both operands are in (0, MaxInt64], and expiration >= timestamp, so the difference is
	// in [0, MaxInt64) and cannot wrap.
	windowMS := expiration - timestamp
	const maxWindowMS = int64(maxExpirationWindow / time.Millisecond)
	if windowMS > maxWindowMS {
		return nil, fmt.Errorf(
			"the node dated this transaction to stay broadcastable for %d ms, past the %d ms this signer allows — see maxExpirationWindow: Phase 3's 180s withdrawal reservation assumes TRON's ~60s expiration, and a longer-lived transfer can land after its reservation has lapsed",
			windowMS, maxWindowMS)
	}
	refBlockBytes, err := hexField(rawData, "ref_block_bytes")
	if err != nil {
		return nil, err
	}
	refBlockHash, err := hexField(rawData, "ref_block_hash")
	if err != nil {
		return nil, err
	}

	// ── our own bytes, our own digest ──
	body := encodeTransferRaw(refBlockBytes, refBlockHash, expiration, timestamp, owner, to, amount)
	sum := sha256.Sum256(body)
	return sum[:], nil
}

// encodeTransferRaw serialises protocol.Transaction.raw for a single TransferContract, exactly as
// java-tron does. Field numbers come from the protocol:
//
//	Transaction.raw     : ref_block_bytes=1, ref_block_hash=4, expiration=8, contract=11, timestamp=14
//	  Contract          : type=1 (enum), parameter=2 (google.protobuf.Any)
//	    Any             : type_url=1, value=2
//	      TransferContract: owner_address=1, to_address=2, amount=3
//
// Hand-rolled rather than pulled from the tron protobuf package on purpose: this is ~40 lines against a
// dependency measured in thousands, it is the one function that decides what our key signs, and it must
// stay readable by whoever audits that decision. It is not trusted on its own authority either — the
// tests hold it against real transaction bodies captured from Nile, which is what proves it agrees with
// the node byte-for-byte rather than merely agreeing with itself.
func encodeTransferRaw(refBlockBytes, refBlockHash []byte, expiration, timestamp int64, owner, to []byte, amount int64) []byte {
	var transfer []byte
	transfer = appendPBBytes(transfer, 1, owner)
	transfer = appendPBBytes(transfer, 2, to)
	transfer = appendPBVarint(transfer, 3, uint64(amount))

	var any []byte
	any = appendPBBytes(any, 1, []byte(transferContractTypeURL))
	any = appendPBBytes(any, 2, transfer)

	var contract []byte
	contract = appendPBVarint(contract, 1, contractTypeTransfer)
	contract = appendPBBytes(contract, 2, any)

	var raw []byte
	raw = appendPBBytes(raw, 1, refBlockBytes)
	raw = appendPBBytes(raw, 4, refBlockHash)
	raw = appendPBVarint(raw, 8, uint64(expiration))
	raw = appendPBBytes(raw, 11, contract)
	raw = appendPBVarint(raw, 14, uint64(timestamp))
	return raw
}

// appendPBVarint appends a protobuf varint field (wire type 0).
func appendPBVarint(b []byte, field int, v uint64) []byte {
	b = appendVarint(b, uint64(field)<<3)
	return appendVarint(b, v)
}

// appendPBBytes appends a protobuf length-delimited field (wire type 2).
func appendPBBytes(b []byte, field int, val []byte) []byte {
	b = appendVarint(b, uint64(field)<<3|2)
	b = appendVarint(b, uint64(len(val)))
	return append(b, val...)
}

func appendVarint(b []byte, v uint64) []byte {
	for v >= 0x80 {
		b = append(b, byte(v)|0x80)
		v >>= 7
	}
	return append(b, byte(v))
}

// addressField reads an address out of the NODE's raw_data, in whichever spelling it used.
func addressField(m map[string]any, key string) ([]byte, error) {
	s, ok := m[key].(string)
	if !ok || s == "" {
		return nil, fmt.Errorf("raw_data is missing %s", key)
	}
	b, err := decodeNodeAddress(s)
	if err != nil {
		return nil, fmt.Errorf("raw_data %s: %w", key, err)
	}
	return b, nil
}

// hexField reads a hex-encoded byte string.
func hexField(m map[string]any, key string) ([]byte, error) {
	s, ok := m[key].(string)
	if !ok || s == "" {
		return nil, fmt.Errorf("raw_data is missing %s", key)
	}
	b, err := hex.DecodeString(s)
	if err != nil {
		return nil, fmt.Errorf("raw_data %s is not hex: %w", key, err)
	}
	return b, nil
}

// int64Field reads a JSON number exactly.
//
// The client decodes with UseNumber precisely so this can be exact. A float64 still round-trips every
// value TRON uses today, but "today" is not a property a signer should rest an amount on: past 2^53 sun
// a float64 silently rounds, and the rounded figure is what we would then check the intent against and
// encode into the body. So a float64 is accepted only where it is provably lossless, and refused —
// never truncated — where it is not. (P0.7: bound the RAW input, because the lossy cast destroys the
// evidence you would have checked.)
func int64Field(m map[string]any, key string) (int64, error) {
	v, ok := m[key]
	if !ok {
		return 0, fmt.Errorf("raw_data is missing %s", key)
	}
	switch n := v.(type) {
	case json.Number:
		i, err := n.Int64()
		if err != nil {
			return 0, fmt.Errorf("raw_data %s is not an int64: %w", key, err)
		}
		return i, nil
	case float64:
		const maxExactFloat64Int = 1 << 53
		// Range FIRST, and with the comparison written so NaN fails it. Converting an out-of-range
		// float64 to int64 is undefined in Go — on amd64 it yields int64's minimum, and NaN yields the
		// same — so `n != float64(int64(n))` would be asking the undefined result whether it likes
		// itself. It happens to answer correctly here, and that is not a property to ship on a signer.
		// (P0.7 taught this on the .NET side, where an out-of-range `(int)` cast SATURATES and NaN
		// becomes a perfectly ordinary 0: bound the RAW input, because the cast destroys the evidence
		// you meant to check.)
		if !(n >= -maxExactFloat64Int && n <= maxExactFloat64Int) {
			return 0, fmt.Errorf("raw_data %s (%v) is NaN, infinite, or past the range a float64 carries exactly; refusing to sign a value we cannot read back with certainty", key, n)
		}
		if n != math.Trunc(n) {
			return 0, fmt.Errorf("raw_data %s is not a whole number (%v)", key, n)
		}
		return int64(n), nil
	default:
		return 0, fmt.Errorf("raw_data %s has unexpected type %T", key, v)
	}
}

func bytesEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
