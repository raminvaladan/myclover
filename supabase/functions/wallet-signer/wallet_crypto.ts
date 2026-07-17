// Deno port of the wallet service's key derivation — the half of Phase 5 that has to be
// byte-identical to Go, because the addresses it produces already exist on chain.
//
// Mirrors, in order:
//   crypto-wallet-service/pkg/crypto/encryption.go  (Decrypt + deriveKey)
//   crypto-wallet-service/pkg/tron/wallet.go        (MnemonicToSeed + DeriveAddress)
//
// Every constant here is load-bearing: change one and the derived address silently becomes a
// different, valid TRON address that holds nothing. `verify` in index.ts is what catches that, by
// re-deriving the addresses Go already wrote to the database — proven, not assumed: a build with
// `index + 1` here derived TMdWcYBGsHCTGPeDA1KabEqN581mtUHcXP for a wallet stored as
// TTxhHuvZSHWqmAxmimeLbCYJ1nMhk952E9, and the check caught it.

import { argon2id } from "npm:@noble/hashes@1.8.0/argon2";
import { keccak_256 } from "npm:@noble/hashes@1.8.0/sha3";
import { sha256 } from "npm:@noble/hashes@1.8.0/sha2";
import { secp256k1 } from "npm:@noble/curves@1.9.0/secp256k1";
import { HDKey } from "npm:@scure/bip32@1.7.0";
import { mnemonicToSeedSync } from "npm:@scure/bip39@1.6.0";
import { base58 } from "npm:@scure/base@1.2.6";

// ── Argon2id parameters — encryption.go's consts. All six must match. ───────────────────────
// Go: argon2.IDKey([]byte(keyString), salt, argonTime, argonMemory, argonThreads, keyBytes)
//     argonTime=1, argonMemory=64*1024 (KiB), argonThreads=4, keyBytes=32
// @noble's `m` is KiB too, and its default version (0x13) is the one Go's argon2.IDKey uses.
const ARGON_TIME = 1;
const ARGON_MEMORY_KIB = 64 * 1024;
const ARGON_THREADS = 4;
const KEY_BYTES = 32;

const SALT_LENGTH = 16;
const NONCE_LENGTH = 12;
const GCM_TAG_LENGTH = 16;

/** TRON BIP44 path. Go derives 44' → 195' → 0' → 0 → index; hd_index comes from the wallet row. */
export function tronPath(index: number): string {
  return `m/44'/195'/0'/0/${index}`;
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error("odd-length hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) throw new Error("invalid hex");
    out[i] = byte;
  }
  return out;
}

/**
 * Decrypts a `wallets.encrypted_seed` value, returning the wallet's own 12-word mnemonic.
 *
 * Go's Encrypt packs: hex( salt[16] | nonce[12] | ciphertext+tag ). WebCrypto's AES-GCM expects
 * the tag appended to the ciphertext, which is exactly what Go's gcm.Seal produces — so the
 * ciphertext slice crosses over unchanged.
 *
 * ⚠️ `key` is the 64-char hex STRING, hashed as its ASCII bytes — Go passes []byte(keyString)
 * without hex-decoding it. Decoding it here would derive a different AES key and every wallet
 * would fail to decrypt. Verified by mutation rather than asserted: a build calling
 * hexToBytes(key) here returned "Decryption failed" for a wallet the real build matches.
 */
export async function decryptSeed(encryptedHex: string, key: string): Promise<string> {
  const data = hexToBytes(encryptedHex);
  if (data.length < SALT_LENGTH + NONCE_LENGTH + GCM_TAG_LENGTH) {
    throw new Error("encrypted data too short");
  }

  const salt = data.subarray(0, SALT_LENGTH);
  const nonce = data.subarray(SALT_LENGTH, SALT_LENGTH + NONCE_LENGTH);
  const ciphertext = data.subarray(SALT_LENGTH + NONCE_LENGTH);

  const aesKey = argon2id(new TextEncoder().encode(key), salt, {
    t: ARGON_TIME,
    m: ARGON_MEMORY_KIB,
    p: ARGON_THREADS,
    dkLen: KEY_BYTES,
  });

  const imported = await crypto.subtle.importKey("raw", aesKey, "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: nonce, tagLength: GCM_TAG_LENGTH * 8 },
    imported,
    ciphertext,
  );

  aesKey.fill(0);
  return new TextDecoder().decode(plaintext);
}

/**
 * Base58Check, as Go's base58Check does it: append the first 4 bytes of SHA256(SHA256(data)).
 *
 * Hand-rolled rather than taken from a library because the checksum convention is the one thing
 * a library could reasonably differ on; base58 itself is delegated to @scure/base, and the 16
 * production addresses are what actually arbitrate whether this pair is right.
 */
function base58Check(payload: Uint8Array): string {
  const checksum = sha256(sha256(payload)).subarray(0, 4);
  const full = new Uint8Array(payload.length + 4);
  full.set(payload, 0);
  full.set(checksum, payload.length);
  return base58.encode(full);
}

/** TRON address = Base58Check( 0x41 | keccak256(pubkey_uncompressed[1:])[12:] ). */
export function publicKeyToTronAddress(uncompressedPubKey: Uint8Array): string {
  // Drop the 0x04 uncompressed-point prefix — TRON hashes the 64 coordinate bytes only.
  const hash = keccak_256(uncompressedPubKey.subarray(1));
  const raw = new Uint8Array(21);
  raw[0] = 0x41;
  raw.set(hash.subarray(12), 1);
  return base58Check(raw);
}

export interface DerivedKey {
  address: string;
  privateKey: Uint8Array;
}

/**
 * Derives the TRON address + private key for one wallet, from its own mnemonic.
 *
 * Note the architecture this reflects, which is NOT one HD tree: every wallet row carries an
 * independently generated mnemonic, so `index` is the wallet's own hd_index within its own tree
 * (a global counter, so in practice each tree uses exactly one index).
 */
export function deriveTronKey(mnemonic: string, passphrase: string, index: number): DerivedKey {
  const seed = mnemonicToSeedSync(mnemonic, passphrase);
  const node = HDKey.fromMasterSeed(seed).derive(tronPath(index));
  if (!node.privateKey) throw new Error("derived node has no private key");

  const privateKey = Uint8Array.from(node.privateKey);
  const uncompressed = secp256k1.getPublicKey(privateKey, false);
  return { address: publicKeyToTronAddress(uncompressed), privateKey };
}
