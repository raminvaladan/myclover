-- Phase 3a — async on-chain queue infrastructure (pgmq).
-- A single durable queue (`onchain_ops`) carries all on-chain jobs, discriminated by a
-- `type` field in the JSONB payload. The NestJS backend connects only via PostgREST/RPC
-- (service_role), so it cannot touch the `pgmq` schema directly — these public wrappers
-- expose just send/read/delete/archive/set_vt, locked to service_role only.

create extension if not exists pgmq;

-- Idempotent queue creation (safe to re-run).
do $$
begin
  perform pgmq.create('onchain_ops');
exception
  when others then
    raise notice 'pgmq queue onchain_ops already present or skipped: %', sqlerrm;
end $$;

-- ── Wrapper RPCs (public, SECURITY DEFINER, service_role-only) ──────────────────────

create or replace function public.queue_send(p_queue text, p_msg jsonb, p_delay integer default 0)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare v_id bigint;
begin
  select s into v_id from pgmq.send(p_queue, p_msg, p_delay) s;
  return v_id;
end;
$$;

create or replace function public.queue_read(p_queue text, p_vt integer, p_qty integer)
returns table(msg_id bigint, read_ct integer, enqueued_at timestamptz, vt timestamptz, message jsonb)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    select r.msg_id, r.read_ct, r.enqueued_at, r.vt, r.message
    from pgmq.read(p_queue, p_vt, p_qty) r;
end;
$$;

create or replace function public.queue_delete(p_queue text, p_msg_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  return pgmq.delete(p_queue, p_msg_id);
end;
$$;

create or replace function public.queue_archive(p_queue text, p_msg_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  return pgmq.archive(p_queue, p_msg_id);
end;
$$;

create or replace function public.queue_set_vt(p_queue text, p_msg_id bigint, p_vt_offset integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pgmq.set_vt(p_queue, p_msg_id, p_vt_offset);
end;
$$;

-- Lock down: only the backend (service_role) may drive the queue.
revoke all on function public.queue_send(text, jsonb, integer)   from public, anon, authenticated;
revoke all on function public.queue_read(text, integer, integer) from public, anon, authenticated;
revoke all on function public.queue_delete(text, bigint)         from public, anon, authenticated;
revoke all on function public.queue_archive(text, bigint)        from public, anon, authenticated;
revoke all on function public.queue_set_vt(text, bigint, integer) from public, anon, authenticated;

grant execute on function public.queue_send(text, jsonb, integer)   to service_role;
grant execute on function public.queue_read(text, integer, integer) to service_role;
grant execute on function public.queue_delete(text, bigint)         to service_role;
grant execute on function public.queue_archive(text, bigint)        to service_role;
grant execute on function public.queue_set_vt(text, bigint, integer) to service_role;
