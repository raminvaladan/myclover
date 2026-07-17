// The signer's selftest. It runs against CHAIN_GOLDENS — 11 transactions the TRON network actually
// executed — so nothing here is graded by the code under test.
//
// It is split into a cheap half and an expensive half on purpose. Deriving a key costs ~977 ms of
// Argon2id against a ~2 s Edge Function CPU budget (measured in Phase 5 step 1), so the encoder and
// refusal suites must not share an invocation with it. See index.ts.

import {
  bytesToHex,
  decodeTronAddress,
  encodeTransferRaw,
  encodeTronAddress,
  hexToBytes,
  recoverTronAddress,
  signTransaction,
  type TransferIntent,
  verifyAndHashRawData,
} from "./tron_tx.ts";
import { CHAIN_GOLDENS, type ChainGolden } from "./testdata_chain.ts";
import { sha256 } from "npm:@noble/hashes@1.8.0/sha2";

export interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

/** The intent a golden's own body describes — the transfer that really happened. */
function intentOf(g: ChainGolden): TransferIntent {
  const value = (g.rawData as any).contract[0].parameter.value;
  return {
    ownerAddress: encodeTronAddress(hexToBytes(value.owner_address)),
    toAddress: encodeTronAddress(hexToBytes(value.to_address)),
    amountSun: value.amount,
  };
}

/**
 * Our protobuf encoding must equal the network's, two independent ways: byte-for-byte against the
 * node's own `raw_data_hex`, and through sha256 against the txID the chain recorded in a block.
 */
export function encoderGoldens(): Check[] {
  const checks: Check[] = [];
  for (const g of CHAIN_GOLDENS) {
    const raw = g.rawData as any;
    const value = raw.contract[0].parameter.value;
    let ourHex = "", ourTxID = "";
    try {
      const body = encodeTransferRaw(
        hexToBytes(raw.ref_block_bytes),
        hexToBytes(raw.ref_block_hash),
        raw.expiration,
        raw.timestamp,
        hexToBytes(value.owner_address),
        hexToBytes(value.to_address),
        value.amount,
      );
      ourHex = bytesToHex(body);
      ourTxID = bytesToHex(sha256(body));
    } catch (e) {
      checks.push({ name: `encode ${g.label} ${g.txID.slice(0, 8)}`, pass: false, detail: String(e) });
      continue;
    }
    checks.push({
      name: `encode == node's raw_data_hex · ${g.label} · ${g.txID.slice(0, 8)}`,
      pass: ourHex === g.rawDataHex,
      detail: ourHex === g.rawDataHex ? undefined : `ours=${ourHex} node=${g.rawDataHex}`,
    });
    checks.push({
      name: `sha256(encode) == chain txID · ${g.label} · ${g.txID.slice(0, 8)}`,
      pass: ourTxID === g.txID,
      detail: ourTxID === g.txID ? undefined : `ours=${ourTxID} chain=${g.txID}`,
    });
  }
  return checks;
}

/** verifyAndHashRawData must reproduce the chain's txID when handed the honest body + intent. */
export function verifyGoldens(): Check[] {
  return CHAIN_GOLDENS.map((g) => {
    try {
      const digest = verifyAndHashRawData({ raw_data: clone(g.rawData), txID: g.txID }, intentOf(g));
      const ours = bytesToHex(digest);
      return {
        name: `verify+hash == chain txID · ${g.label} · ${g.txID.slice(0, 8)}`,
        pass: ours === g.txID,
        detail: ours === g.txID ? undefined : `ours=${ours} chain=${g.txID}`,
      };
    } catch (e) {
      return { name: `verify+hash · ${g.label} · ${g.txID.slice(0, 8)}`, pass: false, detail: String(e) };
    }
  });
}

/**
 * Every one of these MUST be refused. They are the reason the signer exists: each is a body that a
 * hostile or broken node could hand back, and each would move money we never authorised.
 *
 * A "pass" here means the signer threw. A refusal suite that cannot fail proves nothing, so the
 * honest-control case is included: if `honest body accepted` ever fails, the rest of this suite is
 * refusing everything for the wrong reason.
 */
export function refusals(): Check[] {
  const g = CHAIN_GOLDENS.find((x) => x.label === "prize")!;
  const base = () => ({ raw_data: clone(g.rawData), txID: g.txID });
  const intent = intentOf(g);
  const checks: Check[] = [];

  const mustThrow = (name: string, mutate: (tx: any, i: TransferIntent) => void) => {
    const tx = base();
    const i: TransferIntent = { ...intent };
    let threw = false, msg = "";
    try {
      mutate(tx, i);
      verifyAndHashRawData(tx, i);
    } catch (e) {
      threw = true;
      msg = e instanceof Error ? e.message : String(e);
    }
    checks.push({ name, pass: threw, detail: threw ? msg.slice(0, 150) : "ACCEPTED — should have been refused" });
  };

  // The control. Without it, a suite where everything throws looks identical to a correct one.
  let honestOk = false, honestErr = "";
  try {
    honestOk = bytesToHex(verifyAndHashRawData(base(), intent)) === g.txID;
  } catch (e) {
    honestErr = String(e);
  }
  checks.push({ name: "CONTROL: the honest body is accepted and hashes to the chain's txID", pass: honestOk, detail: honestErr || undefined });

  // ── the allow-list, at every level (Go's checked only the top; a reviewer walked Permission_id in) ──
  mustThrow("unknown field at raw_data", (tx) => { tx.raw_data.fee_limit = 1; });
  mustThrow("unknown field in contract[0] — TRON's multisig Permission_id", (tx) => { tx.raw_data.contract[0].Permission_id = 2; });
  mustThrow("unknown field in parameter", (tx) => { tx.raw_data.contract[0].parameter.extra = 1; });
  mustThrow("unknown field in parameter.value", (tx) => { tx.raw_data.contract[0].parameter.value.call_value = 1; });

  // ── the body says what we asked for ──
  mustThrow("two contracts (the second would ride our signature)", (tx) => {
    tx.raw_data.contract.push(clone(tx.raw_data.contract[0]));
  });
  mustThrow("zero contracts", (tx) => { tx.raw_data.contract = []; });
  mustThrow("a non-transfer contract type", (tx) => { tx.raw_data.contract[0].type = "TriggerSmartContract"; });
  mustThrow("a TransferContract label over a different type_url", (tx) => {
    tx.raw_data.contract[0].parameter.type_url = "type.googleapis.com/protocol.TriggerSmartContract";
  });
  mustThrow("the node pays someone else", (tx) => {
    tx.raw_data.contract[0].parameter.value.to_address = "41" + "de".repeat(20);
  });
  mustThrow("the node spends from another wallet", (tx) => {
    tx.raw_data.contract[0].parameter.value.owner_address = "41" + "de".repeat(20);
  });
  mustThrow("the node inflates the amount", (tx) => { tx.raw_data.contract[0].parameter.value.amount += 1; });
  mustThrow("the intent is not the caller's own recipient", (_tx, i) => {
    i.toAddress = encodeTronAddress(hexToBytes("41" + "de".repeat(20)));
  });
  mustThrow("recipient is the zero address (coin would be burned)", (tx, i) => {
    const zero = "41" + "00".repeat(20);
    tx.raw_data.contract[0].parameter.value.to_address = zero;
    i.toAddress = "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb"; // base58 of the zero address
  });

  // ── the transaction dies when we expect it to ──
  mustThrow("expiration window wider than 60s (Phase 3's reservation budget)", (tx) => {
    tx.raw_data.expiration = tx.raw_data.timestamp + 60_001;
  });
  mustThrow("expiration before timestamp", (tx) => { tx.raw_data.expiration = tx.raw_data.timestamp - 1; });
  mustThrow("non-positive timestamp", (tx) => { tx.raw_data.timestamp = 0; });

  // ── numbers we cannot read back exactly (JSON.parse already rounded them) ──
  mustThrow("amount past float64's exact integer range", (tx, i) => {
    tx.raw_data.contract[0].parameter.value.amount = 2 ** 53 + 2;
    i.amountSun = 2 ** 53 + 2;
  });
  mustThrow("amount is NaN", (tx, i) => { tx.raw_data.contract[0].parameter.value.amount = NaN; i.amountSun = NaN; });
  mustThrow("amount is Infinity", (tx, i) => { tx.raw_data.contract[0].parameter.value.amount = Infinity; i.amountSun = Infinity; });
  mustThrow("amount is fractional", (tx, i) => { tx.raw_data.contract[0].parameter.value.amount = 1.5; i.amountSun = 1.5; });
  mustThrow("amount is a string", (tx) => { tx.raw_data.contract[0].parameter.value.amount = "21849929"; });
  mustThrow("no raw_data at all", (tx) => { delete tx.raw_data; });

  // ── the node's txID must agree with ours (signTransaction's canary) ──
  {
    let threw = false, msg = "";
    try {
      signTransaction({ raw_data: clone(g.rawData), txID: "00".repeat(32) }, new Uint8Array(32).fill(1), intent);
    } catch (e) {
      threw = true;
      msg = e instanceof Error ? e.message : String(e);
    }
    checks.push({ name: "the node's txID disagrees with ours", pass: threw, detail: threw ? msg.slice(0, 150) : "ACCEPTED" });
  }

  // ── the address gate is a gate, not an opt-in (base58 only; hex must not skip the checksum) ──
  const gate = (name: string, addr: string) => {
    let threw = false;
    try { decodeTronAddress(addr); } catch { threw = true; }
    checks.push({ name, pass: threw });
  };
  gate("intent address in 41-hex is refused (the checksum must not be optional)", "41b83c6764f0ce8a2ec8bfaaf59c5e0d6a10a9b3e8");
  gate("a one-character typo in a base58 address is refused", "TSmMhHqxhKaHzrsZezm6ZwYcgj5z4pxfSB");
  gate("the base58 zero address is refused", "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb");

  return checks;
}

/**
 * The strongest check we can run without spending a sun: re-sign a transaction the chain already
 * accepted, with the key it was signed by, and require the bytes to be identical.
 *
 * Both btcec (Go) and @noble (Deno) sign with RFC6979 deterministic nonces, so the same digest and
 * key must yield the same signature. If these bytes match, the network has already validated our
 * signer's output — in a block, months of blocks ago.
 */
export function signGolden(g: ChainGolden, privateKey: Uint8Array): Check[] {
  const checks: Check[] = [];
  const intent = intentOf(g);
  const unsigned = { raw_data: clone(g.rawData), txID: g.txID };

  let signed: Record<string, unknown>, txID: string;
  try {
    ({ signedTx: signed, txID } = signTransaction(unsigned, privateKey, intent));
  } catch (e) {
    return [{ name: `sign ${g.label}`, pass: false, detail: String(e) }];
  }

  const ourSig = (signed.signature as string[])[0];
  checks.push({
    name: `signature == the one the chain accepted · ${g.label} · ${g.txID.slice(0, 8)}`,
    pass: ourSig === g.signature,
    detail: ourSig === g.signature ? undefined : `ours=${ourSig} chain=${g.signature}`,
  });
  checks.push({ name: `our txID == chain txID · ${g.txID.slice(0, 8)}`, pass: txID === g.txID });
  checks.push({
    name: `signature recovers the owning wallet · ${g.ownerBase58}`,
    pass: (() => {
      try {
        return recoverTronAddress(hexToBytes(g.txID), hexToBytes(ourSig)) === g.ownerBase58;
      } catch {
        return false;
      }
    })(),
  });
  return checks;
}
