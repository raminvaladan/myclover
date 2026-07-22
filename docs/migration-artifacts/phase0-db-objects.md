# Phase 0 — Raw DB Object Dump (reference)

Read-only capture from `hqgpmgdfwzajmsgdoxab` on 2026-07-22. Companion to
[`phase0-inventory.md`](phase0-inventory.md). Names/shapes only — no secret values.
The **authoritative** DDL comes from the Phase-1 `pg_dump`; this file is the completeness checklist.

---

## Functions (52 — `D` = SECURITY DEFINER, `I` = INVOKER)

```
D  active_network_dbvalue()                         sql
D  admin_force_logout(p_user uuid)                   sql
D  admin_list_sessions(p_user uuid)                  sql
D  admin_run_alert_checks()                          plpgsql
D  admin_system_metrics()                            plpgsql
D  admin_terminate_session(p_session uuid)           sql
D  award_points_for_ticket(uuid,uuid,int)            plpgsql
D  claim_action_request(p_id uuid,p_reviewer uuid)   plpgsql
D  claim_lottery_for_draw(uuid,int)                  plpgsql
D  claim_lottery_for_refund(uuid,int)                plpgsql
D  claim_withdrawal(...11 args...)                   plpgsql
I  enforce_username_cooldown()                       plpgsql   [trigger]
I  ensure_system_user()                              sql
D  expire_stale_action_requests()                    plpgsql
D  finalize_confirmed_ticket_purchase(p_tx_id uuid)  plpgsql
D  finalize_creator_invite_payment(...10 args...)    plpgsql
D  finalize_creator_plan_payment(...11 args...)      plpgsql
D  finalize_subscription_payment(...9 args...)       plpgsql
D  gen_ticket_code()                                 plpgsql
I  grant_creator_welcome_bonus(p_user_id uuid)       plpgsql
D  handle_new_auth_user()                            plpgsql   [auth.users trigger]
D  handle_referral_signup()                          plpgsql   [trigger]
I  has_active_subscription(p_user_id uuid)           sql
D  increment_lottery_views(p_lottery_id uuid)        sql
I  lottery_count_this_month(p_user_id uuid)          sql
D  native_symbol_for(p_network text)                 sql
I  notify_on_transaction()                           plpgsql   [trigger]
D  queue_archive(p_queue text,p_msg_id bigint)       plpgsql   [pgmq wrapper]
D  queue_delete(p_queue text,p_msg_id bigint)        plpgsql   [pgmq wrapper]
D  queue_read(p_queue text,p_vt int,p_qty int)       plpgsql   [pgmq wrapper]
D  queue_send(p_queue text,p_msg jsonb,p_delay int)  plpgsql   [pgmq wrapper]
D  queue_set_vt(p_queue text,p_msg_id bigint,int)    plpgsql   [pgmq wrapper]
D  raise_admin_alert(...7 args...)                   plpgsql
D  record_confirming_ticket_purchase(...9 args...)   plpgsql
D  release_lottery_tickets(p_ticket_ids uuid[])      plpgsql
D  release_reverted_ticket_purchase(p_tx_id uuid)    plpgsql
D  reserve_lottery_tickets(uuid,uuid,int)            plpgsql
D  resolve_admin_alert(p_dedup_key text)             plpgsql
D  set_session_client_info(...4 args...)             plpgsql
D  sync_profile_from_user()                          plpgsql   [trigger]
D  sync_profile_pro()                                plpgsql   [trigger]
D  sync_profile_tickets()                            plpgsql   [trigger]
D  terminate_my_session(p_session uuid)              plpgsql
I  touch_admin_access_updated_at()                   plpgsql   [trigger]
I  touch_support_categories_updated_at()             plpgsql   [trigger]
I  touch_support_tickets_updated_at()                plpgsql   [trigger]
D  track_user_login()                                plpgsql
I  transactions_fill_currency()                      plpgsql   [trigger]
I  update_conversation_last_message()                plpgsql   [trigger]
I  update_follow_counts()                            plpgsql   [trigger]
I  update_lottery_comment_count()                    plpgsql   [trigger]
I  update_updated_at()                               plpgsql   [trigger]
```

**Function EXECUTE grants:** the money/admin SECURITY DEFINER functions are **service_role only**
(hardened). Anon/authenticated EXECUTE is granted only on trigger functions + read helpers:
`enforce_username_cooldown, ensure_system_user, has_active_subscription, lottery_count_this_month,
native_symbol_for (auth only), touch_*, transactions_fill_currency, update_follow_counts,
update_updated_at`. Reproduce these EXECUTE ACLs exactly (a blanket grant would re-expose the
money functions to anon — the `supabase-function-execute-default-grant` trap).

## Triggers (18)
```
admin_access.trg_admin_access_touch          lotteries.trg_lotteries_updated_at
follows.trg_follow_counts                    lottery_comments.trg_lottery_comment_count
lottery_tickets.trg_sync_profile_tickets     messages.trg_update_conv_last_msg
subscriptions.trg_sync_profile_pro           support_categories.trg_support_categories_touch
support_tickets.trg_support_tickets_touch    transactions.trg_notify_on_transaction
transactions.trg_transactions_fill_currency  transactions.trg_transactions_updated_at
users.on_user_referral_signup                users.trg_sync_profile_from_user
users.trg_username_cooldown                  users.trg_users_updated_at
wallets.trg_wallets_updated_at               withdrawal_requests.trg_withdrawal_updated_at
```
(Plus the `auth.users` → `handle_new_auth_user` trigger in the `auth` schema — captured by pg_dump.)

## Enums (8)
```
lottery_status   = draft, active, drawing, completed, cancelled, refunded, refunding, sealed
lottery_type     = time_based, target_based
tx_status        = pending, confirming, completed, failed, refunded
tx_type          = deposit, withdrawal, ticket_purchase, prize, refund, platform_fee,
                   creator_fee, network_fee, sweep, gas_topup
user_role        = user, creator, admin
user_status      = active, suspended, banned
wallet_network   = tron_mainnet, tron_nile      ← note: EVM/Solana networks are VARCHAR, not enum
notification_type= deposit, withdrawal, ticket_purchased, lottery_won, lottery_closed,
                   lottery_refunded, lottery_ticket_sold, new_follower, subscription_activated,
                   subscription_expired, comment_reply, comment_posted, creator_earnings,
                   admin_announcement, admin_request_decision, creator_application_approved,
                   creator_application_rejected, creator_invited_free, creator_invite_received,
                   creator_invite_paid, creator_plan_activated, creator_plan_expiring,
                   creator_plan_expired, creator_bonus_granted
```

## RLS policies (78 public + 3 storage) — by table
```
admin_access              : self_read (SELECT/authenticated)
admin_action_requests     : aar_read (SELECT/authenticated: requester OR approver)
admin_alerts              : admin_read (SELECT/authenticated: users.role=admin)
audit_logs                : insert_service (INSERT/service), select_own (SELECT/public)
chains                    : public_read (SELECT/public true)
conversation_clears       : no_client_access (ALL/anon,auth: false)
conversations             : conv_insert, conv_select (own), conv_service (ALL/service)
creator_applications      : no_client_access                creator_invitations : no_client_access
creator_lottery_grants    : no_client_access                creator_plans       : no_client_access
creator_subscriptions     : no_client_access
fee_claims                : insert/select/update_service (service_role)
follows                   : delete_own, insert_own, public_read
key_manager               : service_only (ALL/public: false)   ← wallet key table, fully denied to clients
lotteries                 : insert_service, lotteries_select (own OR status<>'draft')
lottery_categories        : public_read
lottery_comments          : insert, select (deleted_at is null), service, update (own)
lottery_draw_events       : public read     lottery_draw_transcript : public read
lottery_referrals         : insert_service, select_own
lottery_tickets           : insert_service, select_own
lottery_winners           : insert_service, winners_select (public true)
message_hidden            : no_client_access
messages                  : msg_insert, msg_select, msg_service, msg_update (all own/participant)
notifications             : insert_service, select_own (auth), update_own (auth), update_service
platform_settings         : no_client_access   platform_wallets : no_client_access
point_transactions        : own_read (SELECT/public)
prize_claims              : claims_own_read, insert_service, update_service
profiles                  : public_read (SELECT/public true)
referrals                 : own_read
refund_claims             : select (auth: own), service (ALL/service)
subscriptions             : insert_service, read_own, update_service
support_attachments       : admin_read, self_read (public attachments on own ticket)
support_categories        : read (auth: is_active)
support_internal_notes    : admin_read (admins only — NO user policy by design)
support_messages          : admin_read, self_read (own ticket)
support_tickets           : admin_read, self_read (own)
tokens                    : public_read
transactions              : insert_service, select_own, update_service
user_blocks               : no_client_access
users                     : insert_service, users_select_own (SELECT: id=auth.uid())
wallets                   : insert_service, wallets_select_own (SELECT: user_id=auth.uid())
withdrawal_requests       : select_own, update_service
storage.objects           : lottery_images_owner_{insert,update,delete} (folder = auth.uid())
```

## Table GRANTs — pattern + exceptions
- **Default pattern:** `service_role` = full DML+TRIGGER+TRUNCATE+REFERENCES on all; `anon` +
  `authenticated` = `SELECT,INSERT,UPDATE,DELETE` on most tables (neutralised by the RLS policies
  above — see finding #2).
- **SELECT-only for anon/auth** (writes blocked at grant level too): `lotteries`, `profiles`,
  `transactions`, `users`, `withdrawal_requests`.
- **No anon/auth grant at all** (service_role only — the properly locked tables): **`wallets`,
  `deposit_scan_cursors`**.
- The 4 views (`referral_leaderboard`, `transaction_summary`, `user_profiles`,
  `user_public_profiles`) carry anon/auth DML grants (no-op on views) and are `security_invoker`.

## Migration-ledger drift (finding #1, detail)
- Live ledger: **154** rows, real-clock timestamps, earliest `20260518114448`.
- Repo `supabase/migrations/`: **94** files, synthetic round-hour timestamps
  (`…000000`, `…120000`), earliest `20260602000000`.
- The two use **different timestamp conventions** and differ by ~60 — so the repo files are NOT a
  faithful 1:1 replay log of the live DB. ~58 ledger versions predate the earliest repo file
  (all of `20260518`→`20260601`, i.e. the base-schema migrations).
- ⇒ **Do not rebuild from repo migrations.** Build from `pg_dump --schema-only` (Phase 1),
  cross-check against this inventory, and commit any delta as a fresh tracked migration.

## Realtime, buckets, vault, pgmq, extensions
See [`phase0-inventory.md`](phase0-inventory.md) (publication = 12 tables; RI FULL on
conversations/messages/transactions; 5 buckets; vault secrets `wallet_encryption_key` +
`wallet_mnemonic_passphrase`; pgmq queue `onchain_ops`; extensions pgmq/vault/pgcrypto/
uuid-ossp/pg_stat_statements/plpgsql).
