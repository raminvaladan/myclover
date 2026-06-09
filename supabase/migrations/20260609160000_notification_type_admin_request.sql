-- Admins receive an in-app notification when an action they REQUESTED (a "needs approval"
-- capability under the new admin RBAC) is approved or rejected by a senior admin. Added as
-- its own value (not used in this migration) so the enum-add-then-use-in-one-transaction
-- restriction is moot. Applied to the remote project via the Supabase MCP; tracked here for
-- git parity. See 20260609170000_admin_access_rbac.sql for the tables that drive it.
alter type public.notification_type add value if not exists 'admin_request_decision';
