-- Surface Pro-subscription status on the public profile view so a gold "verified"
-- badge can sit next to a member's name everywhere their username is shown.
-- is_pro is evaluated live (an active, non-expired subscription) and, because the
-- view is SECURITY DEFINER, it is correct for every user regardless of the RLS on
-- the subscriptions table. Appended at the end so CREATE OR REPLACE VIEW keeps the
-- existing column order. Applied to the remote project via the Supabase MCP;
-- tracked here for git parity.
create or replace view public.user_public_profiles as
 select u.id,
        u.username,
        u.role,
        u.social_platform,
        u.social_handle,
        u.social_followers,
        u.followers_count,
        u.following_count,
        u.created_at,
        count(distinct l.id) filter (where l.status = 'completed'::lottery_status) as lotteries_hosted,
        count(distinct lt.id) as tickets_bought,
        u.display_name,
        u.avatar_url,
        (exists (
           select 1
             from subscriptions s
            where s.user_id = u.id
              and s.status = 'active'
              and s.expires_at > now()
        )) as is_pro
   from users u
     left join lotteries l on l.creator_id = u.id
     left join lottery_tickets lt on lt.user_id = u.id
  group by u.id;

grant select on public.user_public_profiles to anon, authenticated;
