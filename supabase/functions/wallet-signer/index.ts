// wallet-signer — the Supabase half of Phase 5 (key isolation).
//
// ⚠️ THE SIGNER IS BUILT AND DELIBERATELY UNREACHABLE. `sign` returns 501. That is the deploy
// staying inert, not work left undone: the OVH box holds the service-role key, so a reachable
// signer would be an oracle that same attacker could call — strictly worse than today, because it
// adds an attack path without removing one. It becomes reachable only once the box cannot call it
// (docs/security-phases-post-p0.md § Phase 5, steps 3–4).
//
// Actions:
//   verify        — re-derive a wallet's address and check it against the stored one. No signing.
//   selftest      — 11 chain goldens through the encoder + verifier, plus the refusal suite. Cheap.
//   selftest-sign — re-sign a transaction the chain accepted and require identical bytes. ~1 s.
//   sign          — 501, on purpose. See above.
//
// WHY A SELFTEST RATHER THAN A TEST SUITE: there is no Deno test runner in this deployment, and the
// checks that matter cannot run locally anyway — they need Vault, the wallet rows, and the chain's
// own transactions. So the proof runs where the code runs, against what the network executed.
//
// The measurement that shapes all of this: Argon2id at 64 MiB costs ~977 ms of a ~2 s CPU budget,
// so anything touching a key gets its own invocation.

import postgres from "npm:postgres@3.4.5";
import { decryptSeed, deriveTronKey } from "./wallet_crypto.ts";
import { encoderGoldens, refusals, signGolden, verifyGoldens, type Check } from "./selftest.ts";
import { CHAIN_GOLDENS } from "./testdata_chain.ts";

interface WalletRow {
  id: string;
  hd_index: number;
  deposit_address: string;
  encrypted_seed: string;
}

interface Mismatch {
  walletId: string;
  hdIndex: number;
  stored: string;
  derived: string | null;
  error?: string;
}

const dbUrl = Deno.env.get("SUPABASE_DB_URL");

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Reads both wallet secrets from Vault.
 *
 * ⚠️ Honest scope note: the box can read Vault too (it holds the pooler password and the
 * service-role key), so sourcing the key here buys NO isolation on its own — that only arrives
 * when the box's database role loses this access. Vault is used because it is where these two
 * values already live, byte-identical to the box's config.yaml, not because it is a boundary yet.
 */
async function loadSecrets(sql: postgres.Sql): Promise<{ encryptionKey: string; passphrase: string }> {
  const rows = await sql<{ name: string; decrypted_secret: string }[]>`
    select name, decrypted_secret
    from vault.decrypted_secrets
    where name in ('wallet_encryption_key', 'wallet_mnemonic_passphrase')
  `;

  const byName = new Map(rows.map((r) => [r.name, r.decrypted_secret]));
  const encryptionKey = byName.get("wallet_encryption_key");
  const passphrase = byName.get("wallet_mnemonic_passphrase");

  // Fail closed and say which one is missing. An empty-but-present secret derives a wrong-but-
  // valid address rather than erroring, which is the exact landmine commit c35b099 shipped four
  // guards against on the Go side; it must not reappear here.
  if (!encryptionKey) throw new Error("vault: wallet_encryption_key missing");
  if (!passphrase) throw new Error("vault: wallet_mnemonic_passphrase missing");
  if (encryptionKey.length === 0) throw new Error("vault: wallet_encryption_key is empty");
  if (passphrase.length === 0) throw new Error("vault: wallet_mnemonic_passphrase is empty");

  return { encryptionKey, passphrase };
}

async function verify(sql: postgres.Sql, walletId: string | null, limit: number) {
  const { encryptionKey, passphrase } = await loadSecrets(sql);

  const wallets = walletId
    ? await sql<WalletRow[]>`
        select id, hd_index, deposit_address, encrypted_seed
        from wallets where id = ${walletId}::uuid
      `
    : await sql<WalletRow[]>`
        select id, hd_index, deposit_address, encrypted_seed
        from wallets where is_active order by hd_index limit ${limit}
      `;

  const mismatches: Mismatch[] = [];
  let matched = 0;
  let deriveMsTotal = 0;
  let slowestMs = 0;

  for (const w of wallets) {
    const started = performance.now();
    // Accumulate timing in `finally`, not per-branch: a mutation-test build that failed to
    // decrypt reported avgDeriveMs=1027 beside slowestDeriveMs=0, because only the success path
    // updated the maximum. Timing that contradicts itself is worse than no timing — the failing
    // calls are precisely the ones whose cost we want to see.
    try {
      const mnemonic = await decryptSeed(w.encrypted_seed, encryptionKey);
      const { address, privateKey } = deriveTronKey(mnemonic, passphrase, w.hd_index);
      privateKey.fill(0);

      if (address === w.deposit_address) {
        matched++;
      } else {
        mismatches.push({
          walletId: w.id,
          hdIndex: w.hd_index,
          stored: w.deposit_address,
          derived: address,
        });
      }
    } catch (err) {
      mismatches.push({
        walletId: w.id,
        hdIndex: w.hd_index,
        stored: w.deposit_address,
        derived: null,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      const elapsed = performance.now() - started;
      deriveMsTotal += elapsed;
      slowestMs = Math.max(slowestMs, elapsed);
    }
  }

  return {
    action: "verify",
    total: wallets.length,
    matched,
    mismatched: mismatches.length,
    // Addresses are public — they are printed on every lottery page. No key material here.
    mismatches,
    timing: {
      totalDeriveMs: Math.round(deriveMsTotal),
      avgDeriveMs: wallets.length ? Math.round(deriveMsTotal / wallets.length) : 0,
      slowestDeriveMs: Math.round(slowestMs),
    },
  };
}

function summarise(checks: Check[]) {
  const failed = checks.filter((c) => !c.pass);
  return {
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.length,
    failures: failed,
  };
}

/**
 * Re-signs a transaction the chain already accepted and requires identical bytes.
 *
 * Costs one Argon2id (~977 ms) and therefore gets its own invocation — sharing one with the encoder
 * suite is what WORKER_RESOURCE_LIMIT is for.
 */
async function selftestSign(sql: postgres.Sql, label: string | null) {
  const { encryptionKey, passphrase } = await loadSecrets(sql);
  const golden = label
    ? CHAIN_GOLDENS.find((g) => g.label === label)
    : CHAIN_GOLDENS.find((g) => g.label === "prize");
  if (!golden) return { error: `no golden labelled ${JSON.stringify(label)}` };

  const rows = await sql<{ id: string; hd_index: number; encrypted_seed: string; deposit_address: string }[]>`
    select id, hd_index, encrypted_seed, deposit_address
    from wallets where deposit_address = ${golden.ownerBase58}
  `;
  if (rows.length !== 1) {
    return { error: `expected exactly one wallet for ${golden.ownerBase58}, found ${rows.length}` };
  }

  const started = performance.now();
  const mnemonic = await decryptSeed(rows[0].encrypted_seed, encryptionKey);
  const { address, privateKey } = deriveTronKey(mnemonic, passphrase, rows[0].hd_index);
  const deriveMs = Math.round(performance.now() - started);

  try {
    // Fail closed if the key does not control the wallet, before it is asked to sign anything —
    // the guard commit c35b099 shipped on the Go side, kept here rather than reinvented later.
    if (address !== rows[0].deposit_address) {
      return { error: `derived ${address} for wallet ${rows[0].deposit_address} — refusing to sign` };
    }
    const signStarted = performance.now();
    const checks = signGolden(golden, privateKey);
    return {
      action: "selftest-sign",
      golden: golden.label,
      owner: golden.ownerBase58,
      ...summarise(checks),
      timing: { deriveMs, signMs: Math.round(performance.now() - signStarted) },
    };
  } finally {
    privateKey.fill(0);
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!dbUrl) return json({ error: "SUPABASE_DB_URL is not set" }, 500);

  let body: { action?: string; walletId?: string; limit?: number; golden?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }

  const action = body.action ?? "verify";

  if (action === "sign") {
    // The signer is BUILT (tron_tx.ts) and proven against transactions the chain accepted — it is
    // simply not reachable. That is the deploy staying inert, not work left undone: the OVH box holds
    // service-role, so exposing this would hand the attacker a signing oracle to call, which is
    // strictly worse than today — it adds a path without removing one. Reaching it needs the
    // credential split first (docs/security-phases-post-p0.md § Phase 5, steps 3–4).
    return json({
      error: "not implemented",
      detail:
        "The signer exists and is selftested, but is deliberately unreachable until the box can no " +
        "longer call it. Enabling it now would be a signing oracle for an attacker holding the box's " +
        "service-role key. See docs/security-phases-post-p0.md § Phase 5.",
    }, 501);
  }

  // The cheap half: 11 chain goldens through the encoder and the verifier, plus the refusal suite.
  // No key material, no database, no Argon2id — so it runs in milliseconds.
  if (action === "selftest") {
    const started = performance.now();
    const checks = [...encoderGoldens(), ...verifyGoldens(), ...refusals()];
    const result = { action: "selftest", ...summarise(checks), timing: { totalMs: Math.round(performance.now() - started) } };
    return json(result, result.failed === 0 ? 200 : 409);
  }

  if (action === "selftest-sign") {
    const sql = postgres(dbUrl, { prepare: false, max: 1 });
    try {
      const result = await selftestSign(sql, body.golden ?? null);
      const failed = "error" in result || (result as { failed: number }).failed !== 0;
      return json(result, failed ? 409 : 200);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : String(err) }, 500);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }

  if (action !== "verify") return json({ error: `unknown action: ${action}` }, 400);

  // Default 1, cap 2 — measured, not chosen. Argon2id at 64 MiB costs ~977 ms of CPU per wallet
  // and an Edge Function worker gets roughly 2 s: verifying all 16 in one call died with
  // WORKER_RESOURCE_LIMIT after ~3 s, and even t=2 (twice the CPU, one wallet) died. Sweeping the
  // fleet therefore means one call per wallet from the caller's side, not a bigger limit here.
  // A default of 100 would have been a number that cannot be served — see docs § Phase 5.
  const limit = Math.min(Math.max(body.limit ?? 1, 1), 2);
  const sql = postgres(dbUrl, { prepare: false, max: 1 });
  try {
    const result = await verify(sql, body.walletId ?? null, limit);
    return json(result, result.mismatched === 0 ? 200 : 409);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  } finally {
    await sql.end({ timeout: 5 });
  }
});
