-- Native-coin-only Phase 5 (hardening guard): a NEW lottery MUST settle in its chain's NATIVE coin.
-- Belt-and-suspenders behind .NET's already-inverted ResolveNetworkTokenAsync (which sets
-- lotteries.token = the chain's native_symbol). If any insert path ever forgets to set `token`, or a
-- future/legacy path defaults it to 'USDT', this trigger rejects the row loudly instead of silently
-- creating a non-settleable USDT lottery.
--
-- Scope = INSERT only → historical rows (incl. the ~76 pre-pivot USDT/tron_nile lotteries, 18 of them
-- still 'draft') are NEVER touched or re-validated. Forward-only clean, exactly like the tokens cutover.
--
-- ⚠️⚠️  APPLY AT CUTOVER ONLY  ⚠️⚠️  (together with 20260706120300_..._deactivate_tokens_CUTOVER)
-- The currently-running (pre-native) build still creates token='USDT' lotteries; applying this guard
-- before the native-only backend + webapp are deployed would reject those inserts and break the live
-- system. Apply together with the rebuild + restart in docs/native-coin-plan.md → "Cutover runbook".

-- 1) Drop the stale 'USDT' default. With it gone an insert that omits `token` fails the existing NOT NULL
--    constraint (explicit) rather than silently defaulting to a non-native symbol. The native .NET path
--    always sets `token` explicitly (from the chain's native_symbol), so no live path relies on the default.
alter table public.lotteries alter column token drop default;

-- 2) Guard: `token` must equal the native_symbol of the lottery's network, resolved from the chains registry.
create or replace function public.enforce_lottery_native_token()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_native text;
begin
  select native_symbol into v_native from public.chains where code = new.network;
  -- Unknown network: defer to the existing lotteries_network_fk (it will reject the row); don't
  -- double-error here.
  if v_native is null then
    return new;
  end if;
  if new.token is distinct from v_native then
    raise exception
      'LOTTERY_TOKEN_NOT_NATIVE: a lottery on network % must settle in its native coin % (got %)',
      new.network, v_native, new.token
      using errcode = 'check_violation';
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_enforce_lottery_native_token on public.lotteries;
create trigger trg_enforce_lottery_native_token
  before insert on public.lotteries
  for each row execute function public.enforce_lottery_native_token();
