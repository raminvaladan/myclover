# MY CLOVER — Auth email templates & setup

Branded, dark-theme HTML for the Supabase Auth emails, matching the login/register
shell (`webapp/app/(auth)/auth.css`). These are **pasted into the Supabase Dashboard**
(hosted project — there is no local `config.toml`), so applying them is a manual step.

| File | Dashboard tab (Authentication → Email Templates) | Suggested subject |
|------|--------------------------------------------------|-------------------|
| `confirm-signup.html`  | **Confirm signup**        | `Confirm your email · MY CLOVER` |
| `reset-password.html`  | **Reset password**        | `Reset your password · MY CLOVER` |
| `magic-link.html`      | **Magic Link**            | `Your sign-in link · MY CLOVER` |
| `change-email.html`    | **Change Email Address**  | `Confirm your new email · MY CLOVER` |

Only **Confirm signup** and **Reset password** are used by the current app
(email confirmation + the forgot-password flow). Magic Link / Change Email are
included so the whole suite is on-brand if you enable them later.

---

## 1. Templates — paste them in

Dashboard → **Authentication → Email Templates** → pick a tab → set the **Subject** →
replace the **Message body** with the matching file's contents → **Save**. Repeat per tab.

Template variables used: `{{ .ConfirmationURL }}` (the action link), `{{ .Email }}`,
`{{ .NewEmail }}` (change-email only), `{{ .SiteURL }}`. Don't rename them.

The logo loads from `https://myclover.win/logo-green.png`. Most clients hide remote
images until the reader clicks "load images" — that's normal; the wordmark text still
shows. (Optional upgrade later: embed the logo as a CID attachment via SMTP.)

---

## 2. Sender name = "MY CLOVER"  ⚠️ needs custom SMTP

Right now emails arrive from **"Supabase Auth" `<noreply@mail.app.supabase.io>`**.
That built-in sender **cannot be renamed**, and it's **rate-limited to a few emails
per hour** — fine for testing, not for production signups.

To make emails come **from MY CLOVER** and send at real volume, add a custom SMTP
provider: Dashboard → **Project Settings → Authentication → SMTP Settings** →
**Enable Custom SMTP**, then set:

- **Sender name:** `MY CLOVER`
- **Sender email:** e.g. `no-reply@myclover.win` (a domain you control)
- **Host / Port / Username / Password:** from your email provider

Recommended providers (any works): **Resend**, **Postmark**, **SendGrid**, **Amazon
SES**, **Brevo**. After connecting, verify your domain and add the **SPF + DKIM** DNS
records the provider gives you — without them, confirmation mail lands in spam.

> Deliverability tip: once DKIM/SPF pass, a **DMARC** record on `myclover.win`
> further improves inbox placement.

---

## 3. URL configuration (so the links land correctly)

Dashboard → **Authentication → URL Configuration**:

- **Site URL:** `https://myclover.win`
- **Redirect URLs** (allowlist — add every one):
  - `https://myclover.win/**`
  - `http://localhost:3001/**`  ← local dev

The app sends users to `…/login?confirmed=1` after they confirm, and to
`…/reset-password` for recovery. Both are covered by the `/**` wildcards above.
If a redirect target isn't allowlisted, Supabase silently falls back to the Site URL.

---

## 4. How the confirm flow works (context)

1. User registers → `webapp/app/(auth)/register/page.tsx` calls `signUp({ …, emailRedirectTo: '<origin>/login?confirmed=1' })`.
2. With **Confirm email ON**, Supabase returns a user but **no session**, so the app
   shows a **"Check your inbox"** notice (with a resend button) instead of logging in.
3. User clicks **Confirm email address** → Supabase's verify endpoint marks the account
   confirmed **server-side**, then redirects to `…/login?confirmed=1`.
4. Login page shows a green "email confirmed — sign in" banner. The user signs in normally.

This deliberately does **not** rely on a PKCE code exchange in the browser, so it works
even when the user registers on a laptop and opens the email on their phone. If a user
tries to sign in **before** confirming, the login page detects `email_not_confirmed` and
offers a one-tap resend instead of a misleading "wrong password" error.

Toggle for email confirmation itself lives at:
Dashboard → **Authentication → Sign In / Providers → Email → "Confirm email"**.

---

## 5. Test checklist

- [ ] Register a new account → the "Check your inbox" screen appears.
- [ ] Email arrives **from MY CLOVER** (after SMTP) with the branded template.
- [ ] Click the link → land on `/login?confirmed=1` with the green banner → sign in works.
- [ ] Try signing in **before** confirming → friendly "confirm first" + working resend.
- [ ] Forgot-password email is branded and the reset flow still works.
