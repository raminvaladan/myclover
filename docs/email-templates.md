# MY CLOVER — auth email templates

Branded, dark-theme HTML for the Supabase Auth emails, matching the login/register shell
(`webapp/app/(auth)/auth.css`).

> **⚠️ These are NOT Resend templates.** A template authored in the Resend dashboard is only used
> when something calls the Resend **API** with a `template_id`. Nothing here does. GoTrue renders
> these files itself and uses Resend purely as an **SMTP relay**, so a Resend "Template" would never
> be reached. The Resend editor is still a fine place to *design* the HTML — just don't publish it
> and expect an effect.

---

## Where they live

| File | GoTrue mailer | Wired? |
|------|---------------|--------|
| `webapp/public/email/confirm-signup.html` | `MAILER_TEMPLATES_CONFIRMATION` | ✅ live |
| `webapp/public/email/reset-password.html` | `MAILER_TEMPLATES_RECOVERY` | ✅ live |
| `webapp/public/email/magic-link.html` | `MAILER_TEMPLATES_MAGIC_LINK` | ❌ not wired |
| `webapp/public/email/change-email.html` | `MAILER_TEMPLATES_EMAIL_CHANGE` | ❌ not wired |

They sit in `webapp/public/` because **self-hosted GoTrue loads a template from a URL, not from a
pasted string.** (That's the split from the hosted-Supabase days, where you pasted the body into
Authentication → Email Templates. There is no such dashboard field on self-host.) So they are served
as ordinary static files at `https://myclover.win/email/<name>.html`.

Template variables: `{{ .ConfirmationURL }}`, `{{ .Email }}`, `{{ .SiteURL }}`, and
`{{ .NewEmail }}` (change-email only). Don't rename them — GoTrue fills these exact names.

---

## How the wiring works

GoTrue fetches the URL **at send time**, on every email — not once at boot. Two consequences worth
knowing:

- **Editing the HTML needs no auth restart.** Change the file, `pm2 reload clover-web`, done.
- **The webapp must be up for auth mail to be branded.** If `myclover.win` can't serve the file,
  GoTrue silently falls back to its plain built-in template — the mail still sends, it just looks
  generic. That is a soft failure, so it won't page anyone; watch for it if a user reports an
  unbranded email.

The config lives in two places on the box, and **both are required**:

```
/opt/supabase/.env
  MAILER_TEMPLATES_CONFIRMATION="https://myclover.win/email/confirm-signup.html"
  MAILER_TEMPLATES_RECOVERY="https://myclover.win/email/reset-password.html"
  MAILER_SUBJECTS_CONFIRMATION="Confirm your email - MY CLOVER"
  MAILER_SUBJECTS_RECOVERY="Reset your password - MY CLOVER"

/opt/supabase/docker-compose.yml   (auth service env block)
  GOTRUE_MAILER_TEMPLATES_CONFIRMATION: ${MAILER_TEMPLATES_CONFIRMATION}
  GOTRUE_MAILER_TEMPLATES_RECOVERY: ${MAILER_TEMPLATES_RECOVERY}
  GOTRUE_MAILER_SUBJECTS_CONFIRMATION: ${MAILER_SUBJECTS_CONFIRMATION}
  GOTRUE_MAILER_SUBJECTS_RECOVERY: ${MAILER_SUBJECTS_RECOVERY}
```

🩸 **The stock Supabase `docker-compose.yml` ships with no `GOTRUE_MAILER_TEMPLATES_*` lines at
all.** Only the `URLPATHS` ones are there. Setting the values in `.env` alone does nothing — the
variable never reaches the container. Both edits, then
`docker compose up -d --no-deps auth`.

### Adding a new template

1. Drop the HTML in `webapp/public/email/`.
2. `pm2 reload clover-web` — **required**. Next builds its `public/` manifest at boot, so a newly
   added file 404s until the process restarts. (Editing an *existing* file needs no reload.)
3. Add the `MAILER_TEMPLATES_*` value to `.env` **and** the `GOTRUE_MAILER_TEMPLATES_*` mapping to
   the compose auth block.
4. `docker compose up -d --no-deps auth`.

---

## How to verify it actually worked

Don't trust "the config looks right" — GoTrue's fallback is silent. Prove the fetch:

```bash
tail -f /var/log/nginx/access.log | grep /email/
```

Trigger a signup or a password reset, and a line appears the moment the mail is sent:

```
"GET /email/reset-password.html HTTP/2.0" 200 1530 "-" "Go-http-client/2.0"
```

`Go-http-client` is GoTrue itself. A 200 there means the branded body went out; no line at all
means it fell back to the built-in template.

---

## Sender

Auth mail goes out as **`no-reply@mail.myclover.win`** (display name `MyClover`) through
`smtp.resend.com:587`. The sending subdomain `mail.myclover.win` is what's verified in Resend —
DKIM at `resend._domainkey.mail.myclover.win`, SPF `v=spf1 include:amazonses.com ~all` at
`send.mail.myclover.win`. Sending from a subdomain rather than the root domain is deliberate: it
keeps sending reputation off `myclover.win`, which carries the site's SEO and brand.

⚠️ **`myclover.win` has no MX record**, so `support@` / `info@` — which Terms, Privacy and the FAQ
all publish as contact addresses — cannot currently *receive* mail. Sending and receiving are
separate concerns; Resend only does the former.

---

## The confirm flow (context)

1. Register → `webapp/app/(auth)/register/page.tsx` calls `signUp({ …, emailRedirectTo: '<origin>/login?confirmed=1' })`.
2. With confirmation on (`ENABLE_EMAIL_AUTOCONFIRM=false`), Supabase returns a user but **no
   session**, so the app shows "Check your inbox" with a resend button instead of logging in.
3. The user clicks the button → Supabase's verify endpoint confirms **server-side**, then redirects
   to `…/login?confirmed=1`.
4. The login page shows a green "email confirmed" banner and the user signs in.

This deliberately avoids a browser PKCE exchange, so registering on a laptop and opening the mail on
a phone still works. Signing in before confirming is detected (`email_not_confirmed`) and offers a
one-tap resend rather than a misleading "wrong password".
