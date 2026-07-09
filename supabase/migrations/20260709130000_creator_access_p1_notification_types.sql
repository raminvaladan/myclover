-- Creator Access (Phase 1) — user-facing notification types for the new
-- creator-onboarding + plan system. Added as their own values (NOT used in this
-- migration) so the enum-add-then-use-in-one-transaction restriction is moot; the
-- consuming code lands in later phases (P3 applications, P4 invites, P5 plans).
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.
-- See .lotto_context.md — Creator Access initiative.

alter type public.notification_type add value if not exists 'creator_application_approved';
alter type public.notification_type add value if not exists 'creator_application_rejected';
alter type public.notification_type add value if not exists 'creator_invited_free';
alter type public.notification_type add value if not exists 'creator_invite_received';
alter type public.notification_type add value if not exists 'creator_invite_paid';
alter type public.notification_type add value if not exists 'creator_plan_activated';
alter type public.notification_type add value if not exists 'creator_plan_expiring';
alter type public.notification_type add value if not exists 'creator_plan_expired';
