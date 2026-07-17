// wallet-signer — the Supabase half of Phase 5 (key isolation).
//
// ⚠️ WHAT THIS DOES TODAY: `verify` only. It re-derives wallet addresses inside Supabase and
// checks them against what the Go service already wrote. It CANNOT sign — `sign` returns 501 on
// purpose. That is not an oversight, it is the deploy being deliberately inert: the OVH box holds
// the service-role key, so a function that signs on request would be a signing oracle the very
// attacker we are defending against could call. Signing lands with the policy engine and the
// credential split, not before. See docs/security-phases-post-p0.md § Phase 5.
//
// WHY THE FUNCTION EXISTS AT ALL RIGHT NOW: it is the probe. Phase 5's whole architecture rests
// on "Supabase can reproduce Go's derivation" — Argon2id at 64 MiB inside an Edge Function is the
// part most likely to be impossible, and finding that out now costs one deploy instead of a
// rewrite. Every phase before this one learned the same lesson the expensive way.

import postgres from "npm:postgres@3.4.5";
import { decryptSeed, deriveTronKey } from "./wallet_crypto.ts";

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

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!dbUrl) return json({ error: "SUPABASE_DB_URL is not set" }, 500);

  let body: { action?: string; walletId?: string; limit?: number };
  try {
    body = await req.json();
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }

  const action = body.action ?? "verify";

  if (action === "sign") {
    return json({
      error: "not implemented",
      detail:
        "Signing is deliberately absent. Enabling it while the OVH box still holds service-role " +
        "would hand the attacker a signing oracle — strictly worse than today. It lands with the " +
        "policy engine and the credential split (docs/security-phases-post-p0.md § Phase 5).",
    }, 501);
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
