/**
 * MY CLOVER admin — shared constants.
 *
 * The platform fee account (`platform@lotto.internal`) carries `role = 'admin'` for internal
 * accounting but is NOT a human admin: it must never appear in the admin-management UI and never
 * receives an `admin_access` row. Filter it out everywhere admins are listed.
 */
export const SYSTEM_ACCOUNT_ID = '00000000-0000-0000-0000-000000000001'
