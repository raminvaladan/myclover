-- P0.1 — Take the money tables away from the browser.
--
-- RLS restricts which ROW, never which COLUMN. These tables carried blanket table-level grants to
-- `authenticated` (lotteries all 51 columns, users all 30, wallets all 11) while their policies only
-- scoped the row to auth.uid(). So "a user may edit their own profile" silently also meant "a user
-- may edit every privileged column on their own row".
--
-- Verified by executing the attacks against this database on 2026-07-16, each inside a rolled-back
-- transaction, impersonating a browser session (set role authenticated + request.jwt.claims):
--   * a creator rewrote their own lottery to winners_percent=0, creator_fee_percent=100,
--     platform_fee_percent=0, total_collected=999999  -> succeeded
--   * a user set their own role='admin' and points=999999                -> succeeded
--   * a user read their own wallets.encrypted_seed (232 chars) + hd_index -> succeeded
-- These are not lint warnings; they are a one-request, no-skill theft available to anyone who signs up.
--
-- Nothing legitimate loses access. Every write to these tables already goes through either a Next.js
-- route holding the service-role key (which bypasses RLS entirely), the .NET API on the pooler role,
-- or the Go wallet service. Confirmed by search: there is not one client-side .update()/.insert()/
-- .delete() against these tables in webapp/ or apps/mobile/ — the browser only ever SELECTs.

-- ── 1. No browser role writes money tables. Ever. ────────────────────────────
revoke insert, update, delete on public.users               from anon, authenticated;
revoke insert, update, delete on public.wallets             from anon, authenticated;
revoke insert, update, delete on public.lotteries           from anon, authenticated;
revoke insert, update, delete on public.withdrawal_requests from anon, authenticated;
revoke insert, update, delete on public.transactions        from anon, authenticated;

-- ── 2. Drop the write policies these grants fed. ─────────────────────────────
-- The revoke above is what closes the hole — a policy grants nothing without the privilege. These are
-- dropped so that a future `grant update ... to authenticated` (a stray migration, a dashboard click)
-- cannot silently reopen all of it, and so the policy list stops advertising a self-service write path
-- that no longer exists. The SELECT policies stay: the browser genuinely reads these rows.
drop policy if exists users_update_own         on public.users;
drop policy if exists wallets_update_own       on public.wallets;
drop policy if exists lotteries_creator_update on public.lotteries;
drop policy if exists lotteries_creator_insert on public.lotteries;
drop policy if exists lotteries_creator_delete on public.lotteries;
drop policy if exists withdrawals_insert_own   on public.withdrawal_requests;

-- ── 3. The wallet seed stops being readable by its owner. ────────────────────
-- encrypted_seed is the ciphertext of the mnemonic that controls the address; hd_index is its
-- derivation position. Neither has any client use — the dashboard reads exactly
-- `select deposit_address, network ... where user_id = ... and is_active` — and the encryption key
-- that would open that ciphertext is still sitting in git history at e08999e, unrotated. Ciphertext
-- once harvested can never be un-harvested, so this must close BEFORE real balances exist.
-- A table-level grant implies every column, so the table grant has to go before column grants mean
-- anything. anon is dropped entirely: wallets_select_own needs an auth.uid(), so anon never had rows.
revoke select on public.wallets from anon, authenticated;
grant select (id, user_id, network, deposit_address, coin_type, is_active, created_at, updated_at, lottery_id)
  on public.wallets to authenticated;
