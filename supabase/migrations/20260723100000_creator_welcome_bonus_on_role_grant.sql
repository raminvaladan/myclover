-- Fire the automatic new-creator welcome bonus "however they got there".
--
-- grant_creator_welcome_bonus() (grant + the "🎁 Welcome gift" notification, atomically) was only
-- invoked from the INVITE paths (finalize_creator_invite_payment + the .NET CreatorInviteService).
-- An admin APPROVING a creator application sets users.role='creator' but never called it — so
-- approved creators silently missed their 25 welcome lotteries AND the notification. Ramin's E2E hit
-- exactly this: an approved applicant got no bonus notification.
--
-- Fix = a single hook on the role transition, so EVERY path (approval, invite, admin promote, direct
-- role change) grants it exactly once. grant_creator_welcome_bonus is idempotent (one-per-user,
-- on-conflict-do-nothing) so the invite paths' now-redundant explicit calls are harmless no-ops.
-- SECURITY DEFINER so the grant/notify inserts succeed regardless of which role performed the UPDATE.

create or replace function public.trg_grant_welcome_bonus_on_creator()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if new.role = 'creator'::public.user_role
     and old.role is distinct from 'creator'::public.user_role then
    perform public.grant_creator_welcome_bonus(new.id);
  end if;
  return new;
end;
$function$;

drop trigger if exists trg_welcome_bonus_on_creator on public.users;
create trigger trg_welcome_bonus_on_creator
  after update of role on public.users
  for each row
  when (new.role = 'creator'::public.user_role and old.role is distinct from 'creator'::public.user_role)
  execute function public.trg_grant_welcome_bonus_on_creator();
