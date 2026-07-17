// Deno port of Phase 4's signer — pkg/tron/{rawdata,signer,address}.go.
//
// Read `crypto-wallet-service/pkg/tron/rawdata.go` before changing anything here. It carries the
// reasoning, and the reasoning was expensive: finding #18 asked for a check on `txID` vs
// `raw_data_hex`, and probing Nile showed /wallet/broadcasttransaction reads NEITHER — it rebuilds
// the transaction from the `raw_data` JSON. So `raw_data` IS the transaction, and two things must
// hold, neither sufficient alone:
//
//   1. the body says what WE asked for — one TransferContract, our owner, our recipient, our amount;
//   2. the digest we sign is the digest of exactly that body, re-serialised by US.
//
// ── Two things that do NOT survive a transcription from Go, and would be silent ──────────────
//
// 1. VARINTS MUST USE BigInt. Go's `v >>= 7` is 64-bit; JavaScript's `>>` coerces to **int32**.
//    Every raw_data carries `timestamp` and `expiration` in milliseconds since the epoch (~1.78e12,
//    i.e. ~2^40.7), so a transcribed encoder mis-encodes EVERY transaction — not an edge case, the
//    common case.
//    🔬 MEASURED rather than reasoned (Node 22, both encoders run over the 11 chain goldens):
//    `1784276455422 >> 7` evaluates to 14570527 instead of 13939659807, and the naive transcription
//    reproduced 0/11 of the bodies the network executed, where this BigInt version reproduces 11/11.
//    It fails closed — our txID disagrees with the node's, so the signature is refused — but it
//    fails on ALL traffic, which is an outage rather than a bug.
//
// 2. `JSON.parse` IS THE LOSSY CAST. Go reads amounts with json.Number (UseNumber) precisely so it
//    can refuse what it cannot represent exactly. JavaScript has no such option — JSON.parse hands
//    back a float64 and the original digits are already gone by the time we look. This is P0.7's
//    lesson in a new place: bound the RAW input, because the cast destroys the evidence. We cannot
//    bound it before the cast here, so we bound what the cast can be trusted to have preserved:
//    Number.isSafeInteger. A value past 2^53 cannot round DOWN into the safe range, so the gate
//    still catches it — see int64Field.

import { sha256 } from "npm:@noble/hashes@1.8.0/sha2";
import { keccak_256 } from "npm:@noble/hashes@1.8.0/sha3";
import { secp256k1 } from "npm:@noble/curves@1.9.0/secp256k1";
import { base58 } from "npm:@scure/base@1.2.6";

/** The only google.protobuf.Any type this signer will sign. */
const TRANSFER_CONTRACT_TYPE_URL = "type.googleapis.com/protocol.TransferContract";

/** protocol.Transaction.Contract.ContractType.TransferContract */
const CONTRACT_TYPE_TRANSFER = 1n;

const TRON_ADDRESS_PREFIX = 0x41;
const TRON_ADDRESS_LEN = 21;

/**
 * How long a transaction we sign may stay broadcastable (expiration − timestamp).
 *
 * 60s is the WHOLE allowance and there is no headroom to give it. Phase 3's `claim_withdrawal`
 * stops counting a withdrawal as in-flight after 180s, and that 180 is THREE 60s terms — reach the
 * signer, expiration, inclusion — not two. Go's first draft used 120s ("60 + 120 = 180"), which
 * spent the inclusion term and calibrated the tripwire to permit exactly what it exists to catch.
 *
 * It is also TRON's own number rather than a taste: the node builds `expiration` from the REFERENCE
 * BLOCK, so the window is 60_000 minus the head block's age, landing in (57_000, 60_000]. The 11
 * real transactions in testdata_chain.ts measure [57_274 … 59_562] — an independent confirmation
 * from the chain, not from this comment.
 *
 * ⚠️ NOT measured against our own clock. Go's first live run refused every honest transfer because
 * the signing box was 154 SECONDS behind the chain. A control that depends on the signer's clock
 * fails closed on honest traffic, which is an outage.
 */
const MAX_EXPIRATION_WINDOW_MS = 60_000;

/** What the CALLER asked for — the yardstick the node's answer is held against. */
export interface TransferIntent {
  ownerAddress: string;
  toAddress: string;
  amountSun: number;
}

// The exact fields this signer understands at each level, and therefore the exact set it can
// re-serialise. An unknown key must STOP the signature, not be skipped: a field we do not encode is
// a field that changes what the network executes while leaving our digest unchanged.
//
// 🩸 Go's version checked only the top level while claiming to cover the transaction. A reviewer
// walked `Permission_id` — TRON's multisig selector — into contract[0] and got a signature. Every
// level is checked here for that reason.
const RAW_DATA_KEYS = new Set(["ref_block_bytes", "ref_block_hash", "expiration", "contract", "timestamp"]);
const CONTRACT_KEYS = new Set(["type", "parameter"]);
const PARAM_KEYS = new Set(["type_url", "value"]);
const VALUE_KEYS = new Set(["owner_address", "to_address", "amount"]);

function refuseUnknownKeys(m: Record<string, unknown>, allowed: Set<string>, where: string): void {
  for (const k of Object.keys(m)) {
    if (!allowed.has(k)) {
      throw new Error(
        `${where} carries an unknown field ${JSON.stringify(k)}: refusing to sign a transaction this signer cannot fully account for`,
      );
    }
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function bytesToHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error("odd-length hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const b = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(b)) throw new Error("invalid hex");
    out[i] = b;
  }
  return out;
}

function doubleSha256(b: Uint8Array): Uint8Array {
  return sha256(sha256(b));
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function isZeroTronAddress(payload: Uint8Array): boolean {
  for (let i = 1; i < payload.length; i++) if (payload[i] !== 0) return false;
  return true;
}

/**
 * Decodes a TRON address to its 21 raw bytes, rejecting anything whose Base58Check checksum fails.
 *
 * 🩸 This is a GATE, and it takes base58 only. Go's version used to accept 41-hex too, behind the
 * comment "hex has no room to hide a typo" — backwards: hex has exactly as much room, which is WHY
 * base58 carries a checksum. Measured during that review: 0/1938 base58 typos got through and
 * 600/600 hex typos did. The checksum was an OPT-IN, not a gate. Node replies legitimately speak
 * hex and read through decodeNodeAddress instead — two callers, two different questions.
 */
export function decodeTronAddress(addr: string): Uint8Array {
  if (!addr) throw new Error("empty address");
  if (addr.length !== 34) {
    throw new Error(`a base58 TRON address is 34 characters, got ${addr.length}`);
  }
  let decoded: Uint8Array;
  try {
    decoded = base58.decode(addr);
  } catch {
    throw new Error(`not a valid base58 TRON address: ${JSON.stringify(addr)}`);
  }
  if (decoded.length !== TRON_ADDRESS_LEN + 4) {
    throw new Error(`not a valid base58 TRON address: ${JSON.stringify(addr)}`);
  }
  const payload = decoded.subarray(0, TRON_ADDRESS_LEN);
  const checksum = decoded.subarray(TRON_ADDRESS_LEN);
  if (payload[0] !== TRON_ADDRESS_PREFIX) {
    throw new Error("address does not start with the TRON prefix byte 0x41");
  }
  if (!bytesEqual(checksum, doubleSha256(payload).subarray(0, 4))) {
    throw new Error(`address checksum does not match: ${JSON.stringify(addr)} is not a real TRON address (mistyped?)`);
  }
  if (isZeroTronAddress(payload)) {
    throw new Error("refusing the TRON zero address: coin sent there is burned");
  }
  return payload;
}

/**
 * Reads an address out of a TronGrid response, which spells it base58 for visible:true and 41-hex
 * for visible:false. Both are accepted here — and only here — because this is NOT a gate: it is how
 * we read what the node CLAIMS, so the claim can be compared byte-for-byte against the intent.
 */
export function decodeNodeAddress(addr: string): Uint8Array {
  if (!addr) throw new Error("empty address");
  if (addr.length === TRON_ADDRESS_LEN * 2) {
    let b: Uint8Array;
    try {
      b = hexToBytes(addr.toLowerCase());
    } catch {
      throw new Error(`not a valid 41-hex TRON address: ${JSON.stringify(addr)}`);
    }
    if (b[0] !== TRON_ADDRESS_PREFIX) {
      throw new Error(`hex address must start with 0x41, got 0x${b[0].toString(16).padStart(2, "0")}`);
    }
    if (isZeroTronAddress(b)) {
      throw new Error("refusing the TRON zero address: coin sent there is burned");
    }
    return b;
  }
  return decodeTronAddress(addr);
}

/** Renders 21 raw address bytes as base58check, so a refusal can name the address it refused. */
export function encodeTronAddress(raw: Uint8Array): string {
  if (raw.length !== TRON_ADDRESS_LEN) return bytesToHex(raw);
  const full = new Uint8Array(raw.length + 4);
  full.set(raw, 0);
  full.set(doubleSha256(raw).subarray(0, 4), raw.length);
  return base58.encode(full);
}

// ── protobuf ────────────────────────────────────────────────────────────────────────────────
//
// ⚠️ BigInt is mandatory here, not stylistic — see the header. JS `>>` is int32.

function appendVarint(out: number[], v: bigint): void {
  if (v < 0n) throw new Error("varint cannot encode a negative value");
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
}

function appendPBVarint(out: number[], field: number, v: bigint): void {
  appendVarint(out, BigInt(field) << 3n);
  appendVarint(out, v);
}

function appendPBBytes(out: number[], field: number, val: Uint8Array): void {
  appendVarint(out, (BigInt(field) << 3n) | 2n);
  appendVarint(out, BigInt(val.length));
  for (const b of val) out.push(b);
}

/**
 * Serialises protocol.Transaction.raw for a single TransferContract, exactly as java-tron does.
 *
 *   Transaction.raw      : ref_block_bytes=1, ref_block_hash=4, expiration=8, contract=11, timestamp=14
 *     Contract           : type=1 (enum), parameter=2 (google.protobuf.Any)
 *       Any              : type_url=1, value=2
 *         TransferContract: owner_address=1, to_address=2, amount=3
 *
 * Not trusted on its own authority: the selftest holds it against 11 real transactions captured from
 * Nile, where the chain's own txID is sha256 of this body. That is what proves it agrees with the
 * network byte-for-byte rather than merely agreeing with itself.
 */
export function encodeTransferRaw(
  refBlockBytes: Uint8Array,
  refBlockHash: Uint8Array,
  expiration: number,
  timestamp: number,
  owner: Uint8Array,
  to: Uint8Array,
  amount: number,
): Uint8Array {
  const transfer: number[] = [];
  appendPBBytes(transfer, 1, owner);
  appendPBBytes(transfer, 2, to);
  appendPBVarint(transfer, 3, BigInt(amount));

  const any: number[] = [];
  appendPBBytes(any, 1, new TextEncoder().encode(TRANSFER_CONTRACT_TYPE_URL));
  appendPBBytes(any, 2, Uint8Array.from(transfer));

  const contract: number[] = [];
  appendPBVarint(contract, 1, CONTRACT_TYPE_TRANSFER);
  appendPBBytes(contract, 2, Uint8Array.from(any));

  const raw: number[] = [];
  appendPBBytes(raw, 1, refBlockBytes);
  appendPBBytes(raw, 4, refBlockHash);
  appendPBVarint(raw, 8, BigInt(expiration));
  appendPBBytes(raw, 11, Uint8Array.from(contract));
  appendPBVarint(raw, 14, BigInt(timestamp));
  return Uint8Array.from(raw);
}

// ── field readers ───────────────────────────────────────────────────────────────────────────

function addressField(m: Record<string, unknown>, key: string): Uint8Array {
  const s = m[key];
  if (typeof s !== "string" || s === "") throw new Error(`raw_data is missing ${key}`);
  try {
    return decodeNodeAddress(s);
  } catch (e) {
    throw new Error(`raw_data ${key}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function hexField(m: Record<string, unknown>, key: string): Uint8Array {
  const s = m[key];
  if (typeof s !== "string" || s === "") throw new Error(`raw_data is missing ${key}`);
  try {
    return hexToBytes(s);
  } catch {
    throw new Error(`raw_data ${key} is not hex`);
  }
}

/**
 * Reads a JSON number that must be an exact integer.
 *
 * ⚠️ This is where Deno and Go legitimately DIVERGE, and the divergence is deliberate. Go reads with
 * json.Number and accepts the full int64 range. JSON.parse has already produced a float64 before we
 * are called, so the digits past 2^53 are gone and no check here can recover them. Number.isSafeInteger
 * is therefore the honest bound: it rejects NaN, ±Infinity, non-integers, and anything outside
 * ±(2^53−1) in one question.
 *
 * It is still SOUND rather than merely convenient: a value above 2^53 cannot round DOWN into the safe
 * range (float64 error is relative, and 2^53+1 rounds to 2^53, which isSafeInteger already rejects),
 * so an oversized amount is caught rather than silently accepted. What it costs is range — this
 * signer refuses above ~9.007e15 sun (~9 billion TRX) where Go refuses above int64. That ceiling is
 * far above any transfer this platform makes and below nothing it needs. Refused, never truncated.
 */
function int64Field(m: Record<string, unknown>, key: string): number {
  if (!(key in m)) throw new Error(`raw_data is missing ${key}`);
  const v = m[key];
  if (typeof v !== "number") {
    throw new Error(`raw_data ${key} has unexpected type ${typeof v}`);
  }
  if (!Number.isSafeInteger(v)) {
    throw new Error(
      `raw_data ${key} (${v}) is NaN, infinite, fractional, or past the range a float64 carries exactly; refusing to sign a value we cannot read back with certainty`,
    );
  }
  return v;
}

/**
 * Checks that unsignedTx describes exactly the transfer `intent` asked for, and returns the digest of
 * the transaction body as WE serialise it — the only digest that may be signed.
 */
export function verifyAndHashRawData(unsignedTx: Record<string, unknown>, intent: TransferIntent): Uint8Array {
  if (!intent) {
    throw new Error("no transfer intent: refusing to sign a transaction with nothing to check it against");
  }

  const rawData = unsignedTx["raw_data"];
  if (!isPlainObject(rawData)) {
    throw new Error("unsigned transaction has no raw_data object — nothing to verify");
  }
  refuseUnknownKeys(rawData, RAW_DATA_KEYS, "raw_data");

  // ── the body says what we asked for ──
  const contracts = rawData["contract"];
  if (!Array.isArray(contracts) || contracts.length !== 1) {
    // Exactly one. A transaction may legally carry more, and every extra one would move money we
    // never authorised while riding the same signature.
    throw new Error(`raw_data must carry exactly one contract, found ${Array.isArray(contracts) ? contracts.length : 0}`);
  }
  const contract = contracts[0];
  if (!isPlainObject(contract)) throw new Error("raw_data.contract[0] is not an object");
  refuseUnknownKeys(contract, CONTRACT_KEYS, "raw_data.contract[0]");
  if (contract["type"] !== "TransferContract") {
    throw new Error(`this signer signs native TRX transfers only, got contract type ${JSON.stringify(contract["type"])}`);
  }
  const parameter = contract["parameter"];
  if (!isPlainObject(parameter)) throw new Error("raw_data.contract[0].parameter is not an object");
  refuseUnknownKeys(parameter, PARAM_KEYS, "raw_data.contract[0].parameter");
  if (parameter["type_url"] !== TRANSFER_CONTRACT_TYPE_URL) {
    // The type_url is what the node deserialises the parameter AS. A TransferContract label over a
    // different type_url is a different contract.
    throw new Error(
      `unexpected parameter type_url ${JSON.stringify(parameter["type_url"])}, want ${JSON.stringify(TRANSFER_CONTRACT_TYPE_URL)}`,
    );
  }
  const value = parameter["value"];
  if (!isPlainObject(value)) throw new Error("raw_data.contract[0].parameter.value is not an object");
  refuseUnknownKeys(value, VALUE_KEYS, "raw_data.contract[0].parameter.value");

  const owner = addressField(value, "owner_address");
  const to = addressField(value, "to_address");
  const amount = int64Field(value, "amount");

  const wantOwner = decodeTronAddress(intent.ownerAddress);
  const wantTo = decodeTronAddress(intent.toAddress);
  if (!Number.isSafeInteger(intent.amountSun)) {
    throw new Error(`intent amountSun (${intent.amountSun}) is not an exact integer`);
  }

  // Compared as decoded bytes, not as strings: the node may answer in base58 or in 41-hex, and those
  // are the same address. Only the bytes it will execute against are worth comparing.
  if (!bytesEqual(owner, wantOwner)) {
    throw new Error(
      `the node's transaction spends from ${encodeTronAddress(owner)}, we asked to spend from ${intent.ownerAddress} — refusing to sign`,
    );
  }
  if (!bytesEqual(to, wantTo)) {
    throw new Error(
      `the node's transaction pays ${encodeTronAddress(to)}, we asked to pay ${intent.toAddress} — refusing to sign`,
    );
  }
  if (amount !== intent.amountSun) {
    throw new Error(`the node's transaction sends ${amount} sun, we asked to send ${intent.amountSun} — refusing to sign`);
  }

  // ── the transaction dies when we expect it to ──
  const expiration = int64Field(rawData, "expiration");
  const timestamp = int64Field(rawData, "timestamp");
  // No "has it already expired?" check — that is the network's question, it answers it plainly
  // (TRANSACTION_EXPIRATION_ERROR, before any fee), and asking it locally would only add our clock's
  // opinion to a decision that does not need it.
  if (timestamp <= 0 || expiration <= 0) {
    throw new Error(
      `raw_data timestamps must be positive milliseconds since the epoch, got timestamp=${timestamp} expiration=${expiration}`,
    );
  }
  if (expiration < timestamp) {
    throw new Error(`the node dated this transaction to expire (${expiration}) before it was created (${timestamp})`);
  }
  // Safe: both operands passed isSafeInteger and expiration >= timestamp, so the difference is exact
  // and non-negative. (Go had to bound these explicitly because time.Duration counts NANOseconds and
  // the obvious spelling overflowed; here the isSafeInteger gate above already did that work.)
  const windowMS = expiration - timestamp;
  if (windowMS > MAX_EXPIRATION_WINDOW_MS) {
    throw new Error(
      `the node dated this transaction to stay broadcastable for ${windowMS} ms, past the ${MAX_EXPIRATION_WINDOW_MS} ms this signer allows — Phase 3's 180s withdrawal reservation assumes TRON's ~60s expiration, and a longer-lived transfer can land after its reservation has lapsed`,
    );
  }

  const refBlockBytes = hexField(rawData, "ref_block_bytes");
  const refBlockHash = hexField(rawData, "ref_block_hash");

  // ── our own bytes, our own digest ──
  const body = encodeTransferRaw(refBlockBytes, refBlockHash, expiration, timestamp, owner, to, amount);
  return sha256(body);
}

export interface SignedResult {
  signedTx: Record<string, unknown>;
  txID: string;
}

/**
 * Signs the unsigned transaction the node built — but only after proving it is the transfer `intent`
 * asked for. Returns the signed transaction and the hash WE computed, which is the hash to record.
 */
export function signTransaction(
  unsignedTx: Record<string, unknown>,
  privateKey: Uint8Array,
  intent: TransferIntent,
): SignedResult {
  // The digest is ours: computed from the body the network will execute, equal to nothing we were
  // handed. Everything the signature authorises is decided here.
  let digest: Uint8Array;
  try {
    digest = verifyAndHashRawData(unsignedTx, intent);
  } catch (e) {
    throw new Error(`refusing to sign: ${e instanceof Error ? e.message : String(e)}`);
  }
  const ourTxID = bytesToHex(digest);

  // The node's own txID must agree with ours. Safety does not depend on this — we sign `digest`
  // whatever the node claims — but a node that disagrees with us about what this transaction IS is
  // either lying or has changed a serialisation rule under us, and a custodial signer answers both by
  // stopping. It is also the canary for the second case.
  const nodeTxID = unsignedTx["txID"];
  if (typeof nodeTxID !== "string" || nodeTxID !== ourTxID) {
    throw new Error(
      `refusing to sign: the node calls this transaction ${String(nodeTxID)}, we make it ${ourTxID} — the body it showed us is not the body it hashed (or our serialisation has drifted from the network's)`,
    );
  }

  if (privateKey.length !== 32) {
    throw new Error(`private key must be 32 bytes, got ${privateKey.length}`);
  }

  // @noble defaults to lowS canonical signatures with RFC6979 deterministic nonces, which is what
  // btcec's SignCompact produces on the Go side.
  const sig = secp256k1.sign(digest, privateKey);
  const compact = sig.toCompactRawBytes(); // [R][S]

  // TRON wants [R][S][V], V being the recovery id 0..3. (Go gets [V+27][R][S] from SignCompact and
  // subtracts 27; @noble hands the recovery id back directly.)
  const tronSig = new Uint8Array(65);
  tronSig.set(compact, 0);
  tronSig[64] = sig.recovery;

  const signedTx: Record<string, unknown> = { ...unsignedTx, signature: [bytesToHex(tronSig)] };
  return { signedTx, txID: ourTxID };
}

/**
 * Recovers the signer's address from a TRON [R][S][V] signature over `digest`.
 *
 * This is the selftest's arbiter: a signature is only meaningful if it recovers the key that was
 * supposed to make it, and checking that needs no broadcast and no money.
 */
export function recoverTronAddress(digest: Uint8Array, tronSig: Uint8Array): string {
  if (tronSig.length !== 65) throw new Error(`a TRON signature is 65 bytes, got ${tronSig.length}`);
  const sig = secp256k1.Signature.fromCompact(tronSig.subarray(0, 64)).addRecoveryBit(tronSig[64]);
  const pub = sig.recoverPublicKey(digest).toRawBytes(false); // uncompressed, 65 bytes
  // Same derivation as wallet_crypto.publicKeyToTronAddress, reached from the signature side.
  return encodeTronAddress(tronAddressFromUncompressed(pub));
}

function tronAddressFromUncompressed(pub: Uint8Array): Uint8Array {
  const raw = new Uint8Array(21);
  raw[0] = TRON_ADDRESS_PREFIX;
  raw.set(keccak_256(pub.subarray(1)).subarray(12), 1);
  return raw;
}
