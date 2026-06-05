-- Admin broadcast / announcements: a new notification_type so the admin can push
-- one message to many users' notification feeds at once. Added as its own value
-- (not used in this migration, so the enum-add-in-transaction restriction is moot).
-- Applied to the remote project via the Supabase MCP; tracked here for git parity.
alter type public.notification_type add value if not exists 'admin_announcement';
