-- Creator Access (Phase 3) — storage bucket for application proof screenshots.
--
-- Path 1 applicants upload a screenshot of their published promo post as human-reviewed
-- evidence. Uploaded server-side with the service role (bypasses storage RLS) at the
-- unguessable path {uid}/{applicationId}.ext, exactly like the avatars / lottery-images
-- buckets. Public bucket = public read via the object URL (a social post is already public;
-- the path is unguessable). Idempotent. Applied to the remote project via the Supabase MCP;
-- tracked here for git parity. See .lotto_context.md — Creator Access initiative.

insert into storage.buckets (id, name, public)
values ('creator-applications', 'creator-applications', true)
on conflict (id) do nothing;
