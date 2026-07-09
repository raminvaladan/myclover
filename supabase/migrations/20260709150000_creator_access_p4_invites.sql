-- Creator Access (Phase 4) — Path 2 (invitations): atomic finalize for a PAID invite.
--
-- Mirrors finalize_subscription_payment (phase-3d): the worker's invite-payment handler does the
-- idempotency-marked on-chain transfer (invitee -> inviter, 100% of the native-TRX price), then calls
-- this in ONE transaction to record the payment tx + grant creator access + mark the invitation paid.
-- So a rolled-back retry never leaves a duplicate tx or a half-granted creator, and a redelivery finds
-- the invitation already 'paid' and no-ops. service_role only (the worker calls it via the DB link).
--
-- Free invites are granted inline by the API (no money) and don't use this. Applied to the remote
-- project via the Supabase MCP; tracked here for git parity. See .lotto_context.md — Creator Access.

create or replace function public.finalize_creator_invite_payment(
  p_invitation_id  uuid,
  p_invitee_id     uuid,
  p_wallet_id      uuid,
  p_tx_hash        text,
  p_amount_sun     bigint,
  p_from           text,
  p_to             text,
  p_balance_before bigint,
  p_network        text,
  p_symbol         text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status  text;
  v_inviter uuid;
  v_invitee uuid;
  v_tx_id   uuid;
begin
  -- lock the pending invitation; idempotency gate
  select status, inviter_id, invitee_id
    into v_status, v_inviter, v_invitee
    from public.creator_invitations where id = p_invitation_id for update;

  if not found then
    return jsonb_build_object('status', 'gone');
  end if;
  if v_status = 'paid' then
    return jsonb_build_object('status', 'paid');
  end if;
  if v_status <> 'pending' then
    return jsonb_build_object('status', v_status);
  end if;

  -- the invitee-of-record must match the payer (defensive; the worker passes the resolved invitee)
  if v_invitee is distinct from p_invitee_id then
    return jsonb_build_object('status', 'mismatch');
  end if;

  -- record the invitee's on-chain payment (one tx per finalize → a rolled-back retry can't dup it).
  -- currency = the chain's native symbol + network so the notify_on_transaction trigger renders the
  -- correct "↑ Withdrawal Sent" amount; the app-side handler adds the richer creator-invite notifies.
  insert into public.transactions (
    wallet_id, user_id, type, amount, status, currency, network,
    from_address, to_address, tx_hash, note, balance_before, balance_after, confirmed_at
  ) values (
    p_wallet_id, p_invitee_id, 'withdrawal', p_amount_sun, 'completed', p_symbol, p_network,
    p_from, p_to, p_tx_hash, 'Creator invite — activated',
    p_balance_before, p_balance_before - p_amount_sun, now()
  ) returning id into v_tx_id;

  -- grant creator access to the invitee (never demote an admin; stamp verified_at only if unset)
  update public.users set
    role = case when role = 'admin' then role else 'creator'::public.user_role end,
    creator_source = case when role = 'admin' then creator_source else 'invite_paid' end,
    creator_verified_at = coalesce(creator_verified_at, now()),
    updated_at = now()
  where id = p_invitee_id;

  -- mark the invitation paid
  update public.creator_invitations
    set status = 'paid', accepted_at = now(), tx_id = v_tx_id, updated_at = now()
    where id = p_invitation_id;

  return jsonb_build_object('status', 'paid', 'tx_id', v_tx_id, 'inviter_id', v_inviter);
end;
$$;

revoke all on function public.finalize_creator_invite_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,text,text) from public;
revoke all on function public.finalize_creator_invite_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,text,text) from anon;
revoke all on function public.finalize_creator_invite_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,text,text) from authenticated;
grant execute on function public.finalize_creator_invite_payment(uuid,uuid,uuid,text,bigint,text,text,bigint,text,text) to service_role;
