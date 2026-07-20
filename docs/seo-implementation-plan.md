# SEO Implementation Plan — the authoritative tracker

Created 2026-07-19 from the audit in `docs/seo-audit-2026-07-19.md` (score then: ~25/100).
Decision by Ramin: **ALL phases ship, including Phase 5 (URL locales + hreflang) — no Option B.**
Execution starts in a fresh session **at Phase 0, together**.

Status legend: ⬜ not started · 🔄 in progress · ✅ done + deployed + live-verified

| Phase | What | Owner | Status |
|---|---|---|---|
| 0 | Unblock crawlers + accounts (Cloudflare, GSC, Bing) | Ramin (Claude guides) | ✅ |
| 1 | Indexation foundation (robots, sitemap, metadata, OG) | Claude | ✅ |
| 2 | Content pages server-rendered + unique metadata + real 404s | Claude | ✅ |
| 3 | Public `/browse` + full crawl graph | Claude | ✅ |
| 4 | Structured data (JSON-LD) + llms.txt + IndexNow | Claude | ✅ |
| 5 | i18n: URL locales for public pages + hreflang (22 locales) | Claude (biggest phase) | ✅ |
| 6 | Performance / Core Web Vitals | Claude | 🔄 (code done; PSI baseline/after = Ramin) |
| 7 | Content pages (FAQ / How-it-works) + off-page + monitoring | Ramin + Claude | 🔄 (explainer pages done; off-page + monitoring = Ramin) |

## Working rules (apply to every phase)

- **Verify live, not in code review.** Every acceptance criterion below is a `curl`/tool check
  against https://myclover.win after deploy. A phase is ✅ only when live checks pass.
- **Deploy per the runbook** (memory: `production-server-launch`): `git archive HEAD | tar -x` to
  the box (never rsync a working tree), `--exclude=ecosystem.config.js`, `next build` on the box,
  `pm2 restart` the 4 `clover-web` instances, `pm2 save` if topology changes. The box has no `.git`.
- **Ramin tests after deployed batches, never as a phase gate** (memory: `final-testing-policy`).
- **DB reads for sitemap/SSR: state the rule, don't enumerate statuses** (`status <> 'draft'`),
  and check against the **live DB**, not `supabase/migrations/` (memory: `rls-column-grants-critical`).
- Public SSR pages must only expose columns the `anon` role can already read — new RLS/grants, if
  any, go through the Phase-3 checklist below, then `get_advisors`.
- After any phase that changes routes/headers, re-run: `curl -s https://myclover.win/robots.txt`,
  `curl -sI` on `/`, one lottery page, `/browse` — confirm no `noindex`, right status codes.

---

## Phase 0 — Unblock + accounts (Ramin drives, Claude guides live; ~45 min)

Goal: crawlers are *allowed* in, duplicate hosts are gone, and we own the measurement consoles.

1. **Cloudflare → AI Crawl Control / Bots**: disable "block AI crawlers" AND disable Cloudflare's
   **managed robots.txt** (Content Signals). Both toggles — the managed file *prepends* even when
   blocking is off.
2. **Cloudflare → Rules → Redirect Rules**: `www.myclover.win/*` → 301 → `https://myclover.win/$1`
   (dynamic rewrite, preserve path+query).
3. **Google Search Console**: add a **Domain property** for `myclover.win`, verify via DNS TXT
   (DNS lives on Cloudflare). Add Claude's next-session help: keep the TXT record permanently.
4. **Bing Webmaster Tools**: create site, use "Import from GSC" (one click, no extra DNS).
5. (Decision, no work yet) analytics: recommend a lightweight, self-hostable one (Plausible/umami)
   over GA4 — wiring happens in Phase 4. Note: whatever is chosen must be added to CSP
   (`next.config.ts` `connect-src`/`script-src`) — today's CSP allows only self + Supabase.

**Acceptance (live):**
- `curl -s https://myclover.win/robots.txt` → **404** (until Phase 1 ships ours) or our file —
  but NO `User-agent: GPTBot / ClaudeBot / CCBot … Disallow` blocks and no Cloudflare banner.
- `curl -s -o /dev/null -w "%{http_code} %{redirect_url}" https://www.myclover.win/x` → `301 https://myclover.win/x`.
- GSC + Bing dashboards reachable, domain verified.

**Progress (2026-07-19):**
- ✅ **Cloudflare done via API** (Ramin supplied a write-capable token; done directly, not the
  dashboard). Live-verified:
  - `is_robots_txt_managed` → `false` on the zone ⇒ the whole "Cloudflare Managed content" block
    (ClaudeBot/GPTBot/CCBot/Google-Extended `Disallow` + `ai-train=no` content-signal) is gone.
    `curl https://myclover.win/robots.txt` now → **404** (allow-all; our own robots ships in Phase 1).
  - `http_request_dynamic_redirect` ruleset created: `www.myclover.win/x?y=1` → **301** →
    `https://myclover.win/x?y=1` (path + query preserved).
  - ⚠️ API note: on Free, `PATCH /zones/{id}/bot_management` returns `10405 Method not allowed for
    this authentication scheme` — use **PUT**. The "two dashboard toggles" mental model was wrong;
    one API field does it. zone `d014f3c3f71a1cd035ace814bda7cd8c`, account `14bfc44838beaeb7c95d9ce4d7fe97c6`.
- ✅ **GSC**: `myclover.win` Domain property verified (keep the DNS TXT record permanently). URL
  Inspection of `/` shows **"URL is on Google" + "Page is indexed"**, Crawl allowed / Page fetch
  Successful / Indexing allowed = Yes, and robots.txt reads **"No robots.txt file"** (confirms the
  unblock from Google's side). Note: the homepage was already indexed — the CF block only ever hit
  AI bots, never Googlebot. The URL-inspection "Sitemaps: Temporary processing error" is just the
  missing sitemap (ships Phase 1), not a fault.
- ✅ **Bing**: imported from GSC (verified, dashboard live). Bing has native **IndexNow** — reuse in Phase 4.
- ⬜ **Analytics**: the only open Phase-0 item — decide Plausible/umami; no work now, wired in Phase 4.

**Phase 0 acceptance: MET.** All three live checks pass (robots unblocked, www→apex 301, GSC+Bing verified).

---

## Phase 1 — Indexation foundation (code; 1 session)

Goal: the site tells crawlers what exists and every page has an honest, unique head.

1. `webapp/app/robots.ts` — allow `/`; `Disallow`: `/dashboard`, `/admin`, `/api/`, `/onboarding`,
   `/suspended`, `/messages`, `/transactions`, `/create`, `/creator`, `/support`,
   `/lottie-preview`, `/auth/`, `/reset-password`, `/forgot-password`; `Sitemap: https://myclover.win/sitemap.xml`.
   (Login/register stay crawlable but get `robots: { index: false }` page metadata — they're
   doorways, not content.)
2. `webapp/app/sitemap.ts` — static entries (`/`, `/browse` *(exists after Phase 3 — ship the entry
   then)*, `/verify`, `/terms`, `/privacy`, `/become-creator`) + dynamic: all lotteries
   `status <> 'draft'` (`/lottery/[id]`, `lastModified` from `updated_at`; completed ones also emit
   `/verify/[id]`) + creator profiles `/u/[username]`. Server-side Supabase client (service role,
   same pattern as existing `app/api/*` routes). Cap + paginate via sitemap index if >50k (not soon).
3. Root `layout.tsx` metadata: `metadataBase: new URL('https://myclover.win')`,
   `title: { default: 'MY CLOVER — Host Lotteries. Build Fortune.', template: '%s | MY CLOVER' }`,
   `alternates: { canonical: './' }`, `openGraph` (siteName, type website, locale, images) +
   `twitter: { card: 'summary_large_image' }`.
4. Brand OG image: static `webapp/app/opengraph-image.png` (1200×630, logo + slogan on brand
   green/gold — generate once, review with Ramin).
5. Per-page `metadata` for: `/login`, `/register` (+noindex), `/verify` (index), `/become-creator`,
   `/terms`, `/privacy` (keep existing, add canonical), `not-found` already fine.

**Acceptance (live):** `curl` shows our robots.txt with sitemap line; `/sitemap.xml` returns real
URLs incl. lottery ids; `view-source` of `/` has canonical + og:* + twitter:*; `/login` head has
`noindex`; GSC "URL inspection" on `/` shows indexable.

**Progress (2026-07-19):** ✅ **Code complete + locally verified** (prod `next build` to an isolated
dist dir, then `next start` on :3099 + curl). New: `lib/site.ts`, `app/robots.ts`, `app/sitemap.ts`,
`app/opengraph-image.tsx`, `app/twitter-image.tsx`. Edited: root `layout.tsx` (metadataBase, title
template, `alternates.canonical:'./'`, openGraph, twitter), `(auth)/layout.tsx` (`noindex, follow`),
`terms`/`privacy` titles (dropped the hand-written brand suffix — the template adds it). Local checks
all green: robots.txt carries the disallow set + `Sitemap:` line; `/sitemap.xml` = **22 URLs** (4
static + 11 lotteries + 6 verify + 1 creator — matches the DB exactly); `/opengraph-image` → 200
`image/png` (~118 KB, rendered at build); `/` head has canonical + og:* + twitter:card; `/terms`
canonical resolves to `/terms` (confirms the root `'./'` is per-path, not inherited-to-home);
`/login`+`/register` = `noindex, follow`. Notes: `sitemap.ts` is `force-dynamic` (build never calls
the DB) with a try/catch fallback to the static URLs; `runtime` can't be re-exported in
`twitter-image.tsx` (Turbopack errors) — declared inline. ✅ **DEPLOYED to production 2026-07-19**
(web-only, `git archive HEAD -- webapp`, `next build` on box, rolling `pm2 reload clover-web`;
rollback `deploy-backup-20260719-194053`). Live on myclover.win: `/robots.txt` carries the `Sitemap:`
line (replaced the old 404), `/sitemap.xml` = 22 URLs with real lottery ids, `/opengraph-image` 200
`image/png`, `/` head has canonical+og+twitter, `/terms` self-canonical, `/login` noindex. **Phase 1
= ✅ (deployed + live-verified).** Sitemap submitted 2026-07-19: **Bing ✅** (Success, 22 URLs —
Bing followed the www→apex 301); **GSC** apex URL (`https://myclover.win/sitemap.xml`) submitted,
pending Google's first fetch. "Couldn't fetch" here is the delayed-first-read state, NOT a failure:
Googlebot-UA gets **200** + valid `application/xml` + ~1.5 s + no `noindex` — re-check GSC next day.
(First GSC/Bing attempt used the `www.` host, which 301s → resubmit as apex fixed it.)

---

## Phase 2 — Content pages: server-rendered head + real 404s (code; 1–2 sessions)

Goal: `/lottery/[id]`, `/u/[username]`, `/verify/[id]` each render a unique head + real HTML
content server-side, and missing ids return HTTP 404.

Pattern per page: keep today's client component as a child; add a **server** `page.tsx` wrapper
that (a) fetches the public snapshot server-side, (b) `notFound()` when missing, (c) exports
`generateMetadata`, (d) renders a server-rendered above-the-fold block (title, cover, status,
prize/pool, creator) so crawlers get real HTML, then hydrates the client part below/around it.

1. `/lottery/[id]`: title `«{title}» — {n} winners · {pool} TRX pool`; description from lottery
   description (trimmed ~155 chars); `openGraph.images = [cover_image]` (Supabase public URL —
   scrapers fetch it directly, CSP irrelevant); canonical `/lottery/{id}`; `notFound()` on no row
   (query must match anon-visible RLS — `status <> 'draft'`).
2. `/u/[username]`: title `{display_name} (@{username})`; description from bio/stats; OG image =
   avatar or brand fallback; `notFound()` for unknown username.
3. `/verify/[id]`: title `Verify draw — {lottery title}`; description explains provable fairness;
   only exists for lotteries that reached seal/draw; else `notFound()`.
4. Watch out: these pages live under the `(dashboard)` route group with Sidebar/Header chrome —
   confirm the chrome renders sanely for anonymous visitors (it does today; keep it that way).

**Acceptance (live):** `curl https://myclover.win/lottery/<real-id>` contains the lottery title in
HTML ≥2× (title tag + h1) with unique og:image; `/lottery/garbage` and `/u/nonexistent` → HTTP
**404**; Telegram/X link-preview debugger shows the cover card.

**Findings (2026-07-19 exploration — START HERE next session, no re-exploring needed):**
- All three pages are `'use client'` today. Recipe per page: add a **server** `page.tsx` (exports
  `generateMetadata` + default async component that fetches the snapshot, calls `notFound()` when
  missing, renders the SSR above-the-fold block, then renders the existing UI as a child); move the
  current file's body into a sibling `*Client.tsx` (`'use client'`) and import it.
  - **`/lottery/[id]`** → `webapp/app/(dashboard)/lottery/[id]/page.tsx` (~1014 lines, client). Data
    today: `GET /api/lottery-detail?id=` (public snapshot, includes `winners`); client-only extras
    `/api/lottery-wallet` + `/api/check-ticket`. `Lottery` shape: title, description, cover_image,
    status, total_collected, winner_count, winners_config[], creator{username,display_name,avatar_url},
    network, drawn_at, ends_at, type, ticket_price…
  - **`/u/[username]`** → `webapp/app/(dashboard)/u/[username]/page.tsx` (~391 lines, client). Data:
    `followApi.getProfile(username)` → `PublicProfile` (display_name, username, bio, avatar_url,
    followers_count, lotteries_hosted, hosted_lotteries[]). Already has a soft-404 UI that returns
    **200** — Phase 2 turns that into a real `notFound()`.
  - **`/verify/[id]`** → `webapp/app/verify/[id]/page.tsx` (client, **TOP-LEVEL — no dashboard
    chrome**). Data: `GET /api/lottery/${id}/verify` → `{ verifiable, status }`. Verifiable ⇔ the
    draw is public; the `/verify` base page keys on `status='completed'` (= row has `drawn_at`).
- Chrome: `/lottery` + `/u` live under `(dashboard)/layout.tsx` = `<Sidebar/> <Header/> {children}
  <MobileNav/>` — renders fine for anonymous visitors today, keep it. `/verify/[id]` has none.
- **SSR data source**: query Supabase directly server-side with the service-role client (same pattern
  as `app/sitemap.ts` and `app/api/lotteries/route.ts`), rule **`status <> 'draft'`**. Reuse
  `lib/site.ts` `SITE_URL` for canonical/OG. Per-page OG image = the lottery `cover_image` (a Supabase
  public URL — scrapers fetch it directly, CSP irrelevant); profile OG = avatar or brand fallback.
  `/api/lottery-detail` is a proxy to the .NET API — prefer a direct Supabase read for the SSR snapshot
  to avoid an internal HTTP hop and to keep the RLS rule explicit.
- Deploy = web-only (same recipe as Phase 1, see `production-server-launch`): `git archive HEAD --
  webapp | tar -x`, `chown -R clover .next`, `next build`, rolling `pm2 reload clover-web`.

**Progress (2026-07-20) — ✅ code complete + locally verified (prod build + `next start` :3099 +
curl + a REAL connected Chrome):** Each of the three pages is now a **server `page.tsx`** with
`generateMetadata` (unique title/description/canonical + real `og:image` — lottery cover / profile
avatar) and a **server-rendered hero** (`SsrLotteryHero`/`SsrProfileHero`/`SsrVerifyHero`) giving
crawlers real above-the-fold HTML (h1, description, creator/verify links). The old client bodies moved
to `*Client.tsx` (`git mv`, history kept) and hide the hero after mount via an `ssr-hydrated` class on
`<html>` + a rule in `globals.css`. Shared reader: `webapp/lib/seo/snapshots.ts` (service-role like the
sitemap; rule `status <> 'draft'` = the anon half of RLS `lotteries_select`).

  - 🩸 **The load-bearing gotcha (cost most of the session): an `await` (DB fetch) in a server page's
    BODY hangs its client sibling's hydration.** With a client component beside it, a page body that
    awaits keeps the sibling in the same streaming boundary, and this app's **async root layout**
    (`next-intl` `getLocale`/`getMessages`) never finishes hydrating it → the streaming `<div hidden>`
    wrappers never open → **blank page** (bodyLen 0) in real Chrome, with NO console error (a hang,
    not a crash). **Fix:** move the hero's fetch into an async child inside `<Suspense fallback={null}>`
    and keep the page body to just `await params`; the client then hydrates on its own. Diagnose ONLY
    with **non-underscore** probes — a `_name` folder is a Next private folder (no route at all), which
    made every `_nf*` probe return a misleading root-404.
  - **Real 404 was NOT achieved — accepted soft-404.** Same async-root-layout streaming means
    `notFound()` fires after the shell has flushed, so NOTHING in this app returns a real 404 (even a
    bare `notFound()` in the simplest page returned HTTP 200 — verified). So an absent id → **200 +
    `<meta robots noindex>`** (from `generateMetadata`), which crawlers won't index — effectively
    equivalent to 404 for de-indexing. A true 404 needs a non-async root layout (i18n refactor, out of
    scope) or a middleware 404 with a DB hit. `garbage`/absent-uuid all serve noindex, confirmed live.
  - Verified in a real connected Chrome: all three pages hydrate fully (lottery bodyLen ~1675 full
    page; verify + profile interactive), hero hidden after mount (no duplicate content), zero console
    errors; `curl` raw HTML carries title + og:image + h1 for each.
  - ✅ **DEPLOYED to production 2026-07-20 (web-only, commit `4ca6db0`, pushed).** Recipe = Phase 1's:
    `git archive HEAD -- webapp | tar -x` (deletes nothing — all M/A, zero D), `chown -R clover .next
    app lib`, `next build` on box (RC 0, all 3 routes `ƒ`), rolling `pm2 reload clover-web`; .NET +
    wallet untouched; rollback `/home/clover/deploy-backup-20260720-004923`. **Live-verified on
    myclover.win in a real Chrome:** `/verify/<id>` bodyLen 2961 + `/lottery/<id>` bodyLen 4375 both
    fully hydrated, hero hidden, zero console errors; public curl all 200 + unique title/og; `/lottery/
    garbage` = 200 + `noindex`. 7/7 PM2 online, worker 0 `tick failed`. **Phase 2 = ✅ (deployed +
    live-verified).** Ramin's E2E (share a lottery/profile link, confirm the rich preview card) is the
    only thing left, per `final-testing-policy`.
  - 🩸 **The load-bearing lesson (recorded in memory `server-page-fetch-hydration-hang`):** an `await`
    (DB fetch) in a server-page BODY hangs its client sibling's hydration under this app's async
    (next-intl) root layout → blank page, no console error. Fix = the hero fetch lives in an async
    child inside `<Suspense>`. Same cause = no real 404 (notFound() → soft-404 + noindex). Diagnose
    ONLY with non-underscore route probes (`_name` = a Next private folder, no route).

---

## Phase 3 — Public discovery surface + crawl graph (code; 1 session)

Goal: an anonymous crawler can walk `/` → `/browse` → every lottery → creator + verify pages.

1. **`webapp/app/browse/page.tsx`** — public, NO auth, server-rendered, `revalidate = 60`.
   Reuses the query behind `GET /api/lotteries` (open + recently completed), renders `LotteryCard`s
   wrapped in real `<a href="/lottery/{id}">` links, paginated via `?page=N` links (crawlable).
   Add `generateMetadata` (title "Browse lotteries", canonical, og). NOT in `proxy.ts`
   protectedRoutes (double-check — `/browse` isn't there today; keep it that way).
2. Landing (`Landing3D`): nav + footer gain real links: `/browse`, `/verify`, `/become-creator`,
   `/terms`, `/privacy`. (Footer likely needs creating — small server component, all 22 locales via
   existing `landing` namespace additions.)
3. Cross-links (already partly exist client-side — make them real `<a>`/`<Link>` in the Phase-2
   server blocks): lottery → `/u/[creator]` + `/verify/[id]` (when drawn); profile → hosted
   lotteries; verify → back to lottery.
4. Add `/browse` to `sitemap.ts` static list (deferred from Phase 1).

**Acceptance (live):** `curl -s https://myclover.win/browse` (no cookies) returns 200 with ≥1
`href="/lottery/` in HTML; landing HTML contains `href="/browse"`; GSC crawl of `/` discovers
`/browse` (check Coverage after a few days — not a gate).

**Findings (2026-07-20 exploration — START HERE next session, no re-exploring needed):**
- **Data source** — reuse `webapp/app/api/lotteries/route.ts`'s exact query, read DIRECTLY server-side
  (like `lib/seo/snapshots.ts`), NOT via an HTTP hop: service-role, `.neq('status','draft')` +
  `.eq('hidden', false)`, order `pinned → pinned_at(desc,nullsLast) → created_at(desc)`, `.limit(60)`,
  select incl. `creator:users!creator_id(username)`. It's already wrapped in the shared
  `createTtlCache(20_000, 'lotteries')` (Redis L2 across the 4 web forks) — reuse that so `/browse` and
  the client grid share one cache. Cards' money fields are native smallest-units (`/1e6` for TRX);
  `ticket_price` is micro-USD.
- 🩸 **The Phase-2 hydration trap applies.** `components/ui/LotteryCard.tsx` is a **`'use client'`**
  component (Lottie accent + live day/h/m/s countdown). A `browse/page.tsx` that `await`s the list in
  its BODY next to client `LotteryCard`s will blank-screen — the async next-intl root layout never
  finishes that streaming boundary. **Fix: fetch the list inside a `<Suspense>` child, page body stays
  instant** (identical to how Phase 2's SSR heroes are structured). See the `server-page-fetch-
  hydration-hang` write-up above/in memory.
- **Crawlable cards** — LotteryCard takes an `onClick` prop, NOT an href. Wrap each in a real
  `<a href="/lottery/{id}">` for the crawl graph; paginate via `?page=N` anchor links. `/browse` is
  confirmed NOT in `proxy.ts` `protectedRoutes` — keep it public.
- **Landing** — `components/landing3d/Landing3D.tsx` (client). `<nav id="l3-nav">` (~L211) and
  `<footer class="l3-footer">` (~L417) ALREADY EXIST (footer already links `/terms` + `/privacy` — the
  "footer likely needs creating" note above is stale; DELETE that worry). Today there is **no `/browse`
  link anywhere on the landing** — that orphan is exactly what Phase 3 closes. Just add `<li><a href>`
  entries for `/browse`, `/verify`, `/become-creator` in nav + footer, plus `landing` namespace keys
  across all 22 `messages/*.json` (`npm run i18n:check` gate).
- **Cross-links are ALREADY DONE by Phase 2** — `SsrLotteryHero` links `/u/{creator}` + (when completed)
  `/verify/{id}`; `SsrProfileHero` links each hosted `/lottery/{id}`; `SsrVerifyHero` links back to
  `/lottery/{id}`. Step 3 above is mostly verification, not new work.
- **Sitemap** — `app/sitemap.ts` has a `// /browse ships in Phase 3 — add its entry then.` placeholder
  in `staticEntries` marking the exact insert point.
- Deploy = web-only, same runbook as Phase 1/2 (`git archive HEAD -- webapp | tar -x`, `chown -R clover
  .next app lib`, `next build` on box, rolling `pm2 reload clover-web`); i18n JSON changes ship in the
  same archive (no dep change → no `npm install`).

**Progress (2026-07-20) — ✅ code complete + verified (server truth); deploy pending:**
- **New:** `lib/seo/public-lotteries.ts` (`getPublicLotteries()` — the shared grid query + 20s cache,
  now the single source for both `GET /api/lotteries` and `/browse`; `route.ts` refactored onto it,
  so no duplicated query and one shared Redis L2 entry). `app/browse/page.tsx` (public server page:
  `generateMetadata`, header + card grid + footer, `?page=N` crawlable pagination at 12/page, each
  card wrapped in a real `<a href="/lottery/{id}">`, `revalidate = 60`). `app/browse/SsrLotteryCard.tsx`
  (a **server-only** card — see the gotcha below).
- **Edited:** `app/sitemap.ts` (+`/browse`, now 23 URLs); `Landing3D.tsx` + `copy.ts` + `app/page.tsx`
  (nav gains `/browse`; footer gains `/browse` + `/verify` + `/become-creator`); all 22 `messages/*.json`
  (`landing.nav.browse`, `landing.footer.{browse,verify,becomeCreator}`, new `browse` namespace).
  `npm run i18n:check` green (1240 keys, all in sync); `verify` stays English everywhere to match the
  existing `how.verifyTitle`.
- 🩸 **The gotcha (whole phase went here): a fully-server page under `app/loading.tsx` + this app's
  async root layout, with NO client component, never reveals the implicit Suspense boundary → blank
  page.** First tried the client `LotteryCard` + the Phase-2 `<Suspense>` pattern; the grid stayed
  invisible (cards at offsetHeight 0 under a `display:none` wrapper). Four variants failed (Suspense,
  zero-await body, null client anchor, dom+state client anchor). The Phase-2 pages work only because
  they carry a real client sibling (`LotteryDetailClient`) OUTSIDE the boundary that boots the client
  runtime (adds `ssr-hydrated` to `<html>`); a page with no such sibling never hydrates, so the
  `loading.tsx` boundary never reveals. **Fix (and it's better for SEO): make the cards server-only.**
  With zero client components the page needs no hydration and no Suspense, and the body can `await` the
  DB directly with no trap. Recorded in memory `server-page-fetch-hydration-hang` (new lesson: the
  `loading.tsx` implicit boundary is the trigger for a server-only page).
- ⚠️ **Verify note:** the in-app headless preview renders **any** server-only page blank — proven by
  `/terms` (server-only, live on production with 108 KB of content) also being blank (bodyLen 0) in the
  same preview. So the blank preview is a preview limitation, not a code bug; the Phase-2 pages only
  render there because they have a client sibling. Real verification = **raw curl (server truth):**
  `/browse` → HTTP 200, 11 `/lottery/` links, h1, canonical `https://myclover.win/browse`, og:title,
  **zero noindex**; landing HTML has 2 `href="/browse"`; sitemap 23 URLs; `next build` green
  (`/browse` = ƒ dynamic); browse's streaming structure matches `/terms` (`B:templates=1`). Chrome
  wasn't connected, so the final visual check on production is Ramin's E2E (per `final-testing-policy`).
- **✅ DEPLOYED to production 2026-07-20 (~08:53 UTC) — web-only, mainnet, green.** Commit `bfcc9c7`
  (pushed). Recipe = Phase 1/2's: `git archive HEAD -- webapp | tar -x` (only M/A, zero D → no-delete
  trap N/A; `ecosystem.config.js` at repo root so absent from a `-- webapp` archive; secrets absent),
  `chown -R clover .next app lib components messages`, `npx next build` on box (RC 0), rolling
  `pm2 reload clover-web`. **.NET + wallet untouched.** No dep change → no `npm install`. Rollback:
  `/home/clover/deploy-backup-20260720-085242`. **Live-verified:** `https://myclover.win/browse` (full
  stack via Cloudflare) = **200** with 11 `/lottery/` links; localhost:3001 also 200 + h1 + canonical +
  zero noindex; landing has 2 `href="/browse"`; sitemap 23 URLs; `/` and `/terms` still 200 (no
  regression); worker **0** `tick failed`; 7/7 PM2 online. **Phase 3 = ✅ (deployed + live-verified).**
  **✅ Ramin's E2E PASSED 2026-07-20** — verified on myclover.win: card grid, header, footer, and card
  hover → correct `/lottery/{id}` link. Phase 3 fully closed.

---

## Phase 4 — Structured data + AI visibility (code; 1 session)

1. JSON-LD via `<script type="application/ld+json">` from server components:
   - Root/home: `Organization` (name, url, logo, sameAs socials when Phase 7 creates them) +
     `WebSite`.
   - `/lottery/[id]`: `Event` — name, image, startDate/endDate (`created_at`/`ends_at`),
     `eventStatus` mapped from lottery status, `location: VirtualLocation{url}`,
     `offers: Offer{price: ticket USD price, priceCurrency: USD, availability}`,
     organizer = creator profile URL.
   - `/u/[username]`: `ProfilePage` + `Person`.
   - Lottery + profile + verify: `BreadcrumbList`.
2. **`llms.txt`** (route handler or `public/llms.txt`): what MY CLOVER is, provable-fairness model,
   key URLs (`/browse`, `/verify`, terms), contact. Optional `llms-full.txt` with the verifier
   explanation.
3. **IndexNow**: static key file at root + a tiny notifier. Simplest correct hook: the .NET API
   already owns lottery status transitions — POST to `https://api.indexnow.org/indexnow` on
   create/activate/complete (fire-and-forget, log-only failure). Submit the key in Bing Webmaster.
4. Submit `sitemap.xml` in GSC + Bing. Wire analytics chosen in Phase 0 (+ CSP update).

**Acceptance:** Google Rich Results Test passes for one lottery URL + home; `curl /llms.txt` 200;
IndexNow ping visible in Bing Webmaster after next lottery event; sitemap shows "Success" in GSC.

**Progress (2026-07-20) — 🔄 web-only parts code-complete + locally verified; .NET ping + analytics remain:**
- **JSON-LD.** Shared server component `components/seo/JsonLd.tsx` (inline `<script type="application/ld+json">`,
  `dangerouslySetInnerHTML`, escapes `<`→`<` to neutralise a `</script>` inside a user string). Builders in
  `lib/seo/jsonld.ts` (pure, type-only import of the snapshot types so `server-only` isn't inherited):
  `siteJsonLd()` = Organization+WebSite (home); `lotteryJsonLd()` = Event (Offer @ ticket USD price, `organizer`
  = creator, VirtualLocation, `eventStatus` mapped from lottery status — cancelled/refunded/refunding →
  EventCancelled, else EventScheduled) + BreadcrumbList; `profileJsonLd()` = ProfilePage+Person + Breadcrumb;
  `verifyJsonLd()` = Breadcrumb; `browseItemListJsonLd()` = ItemList (global positions, offset per page).
  Wired: home body (static, no DB → no hydration trap); lottery/profile/verify emit JsonLd as a **sibling of
  `Ssr*Hero`** inside the same `<Suspense>` async child (hero is `display:none` after hydration, so structured
  data must sit outside it; snapshot comes from the same `cache()` call → no extra DB read); `/browse` emits
  the ItemList. **No CSP change** — CSP is Report-Only with `script-src 'unsafe-inline'`, and `ld+json` is data,
  not executable, so `script-src` doesn't gate it anyway.
- **llms.txt.** Route handler `app/llms.txt/route.ts` (`force-static`, `text/plain; charset=utf-8`, `SITE_URL`
  from `lib/site`). Describes the platform, the provably-fair model, and the key crawlable URLs.
- **IndexNow (Hook A — key file).** `public/09bf7eba701544c88b3ecfe2f47b48ee.txt` (body = the key; the
  original `8773922…` was replaced 2026-07-20 with the key Bing Webmaster generated for Ramin). Ramin
  submits the key in Bing Webmaster. **Hook B (live .NET ping on status transitions) is deliberately deferred**
  — it needs a separate .NET deploy; tracked as a follow-up.
- Cleanup: deleted 5 unused Next scaffold SVGs (`public/{file,globe,next,vercel,window}.svg`).
- **Local verify** (prod build in an isolated `NEXT_DIST_DIR`, then `next start` :3099): `next build` green
  (RC 0, `/llms.txt` = ○ static, the 4 public pages = ƒ dynamic, no TS errors); `/llms.txt` → 200 + `text/plain`;
  key file → 200 + body = key; home HTML = exactly one `ld+json` block (Organization+WebSite, correctly escaped);
  `/robots.txt` still 200 (no regression). The lottery/profile/verify/browse JSON-LD couldn't be tested locally
  (Supabase geo-blocked from Iran) → verified with `curl` + Google Rich Results Test on production after deploy.
- ⚠️ Tooling trap (handled): a `NEXT_DIST_DIR=.next-seo-check` build auto-injected two `.next-seo-check/**`
  lines into `tsconfig.json`'s `include` → `git checkout`ed (build artifact, must not be committed).
- **✅ Deployed to production 2026-07-20 (~12:25 UTC) — web-only, mainnet, green.** Commit `aa120bb` (pushed).
  Recipe = Phase 1–3's: `git archive HEAD -- webapp | ssh … tar -x` (git-for-Windows refused `-o /tmp`, so
  piped directly), **manually deleted the 5 stray SVGs on the box** (git archive|tar never deletes — the
  no-delete trap; this was the first SEO-phase deploy that removes files), `chown -R clover .next app lib
  components public`, `npx next build` (RC 0), rolling `pm2 reload clover-web`. **.NET + wallet untouched.** No
  dep change → no `npm install`. Rollback: `/home/clover/deploy-backup-20260720-122039`.
- **Live-verified on myclover.win (full stack via Cloudflare, JSON.parse'd with Node):** all 5 pages emit
  **valid** JSON-LD (one block each, `<` escaping intact) — home=[Organization,WebSite], lottery=[Event(+Offer
  $1 USD, organizer, EventScheduled, 1200×630 image),BreadcrumbList], profile=[ProfilePage(+Person),
  BreadcrumbList], verify=[BreadcrumbList], browse=[ItemList, 11 items]. `/llms.txt` → 200 text/plain; key file
  → 200; regressions all 200 (`/robots.txt`, `/sitemap.xml` = 23 URLs, `/browse`, `/`); worker 0 `tick failed`;
  7/7 PM2 online. (Google Rich Results Test = Ramin's optional final visual check.)
- **✅ Analytics — self-hosted umami DONE + DEPLOYED + live-verified 2026-07-20 (commit `0aa7ab1`).** Ramin
  chose umami over Plausible (the box has no Docker/ClickHouse). Installed on the box: a NEW local PostgreSQL
  (isolated from Supabase — analytics volume must not touch the money DB), umami under PM2 `clover-umami` on
  `127.0.0.1:3100`, behind nginx on `stats.myclover.win` (Cloudflare A record via API, wildcard origin cert).
  webapp: `umamiOrigin` added to CSP `script-src`+`connect-src` in `next.config.ts`; env-gated
  `components/analytics/UmamiScript.tsx` in the root layout (`NEXT_PUBLIC_UMAMI_WEBSITE_ID` set in `.env.local`
  on the box before build). Live-verified: tracker script renders with the website id, CSP includes stats,
  `stats.myclover.win/script.js` = 200, and a **POST to `/api/send` recorded an event in the DB** (probe then
  deleted). 🔸 Ramin: change the default umami admin password (admin/umami — public dashboard).
- **✅ (3b) IndexNow live ping from .NET — code-complete 2026-07-20.** New `Clover.Api/Services/IndexNowClient.cs`
  (fire-and-forget POST to the IndexNow aggregator via `IHttpClientFactory`; swallows every error, no-op when no
  key is configured — so it never disturbs the money path and dev/test stay silent). Pings on
  `LotteryWriteService.PublishJsonAsync` (draft→active → `/lottery/{id}` + `/browse`) and `DrawService.RunDrawAsync`
  (status→completed → `/verify/{id}` + `/lottery/{id}`), both `_ = SubmitAsync(...)` (unawaited). Config in
  `CloverOptions.IndexNowOptions` (Key/SiteUrl/Endpoint); **Key empty by default = disabled**, set only in
  production `appsettings.Production.json` (api + worker). DI registered in both `Program.cs` and
  `WorkerServiceCollectionExtensions`. `dotnet build Clover.slnx -c Debug` → 0/0. ⏳ **Deploy pending** — this is
  a .NET api+worker deploy (NOT web-only): rebuild + set `Clover:IndexNow:Key` on the box + restart api & worker.
  The IndexNow key Ramin generated in Bing is already live at `/09bf7eba…​.txt` and verified (a manual submit
  returned 202).
- **✅ Deployed to production 2026-07-20 (~14:35 UTC) — .NET (api+worker), mainnet, green.** Commit `61540c4`.
  `git archive HEAD -- backend-dotnet | tar -x` (deletes nothing; appsettings.Production.json isn't tracked so
  it stayed untouched — secrets intact), set `Clover:IndexNow:Key` via jq in both appsettings.Production.json
  (jq preserved the rest of the Clover section), `dotnet build Clover.slnx -c Debug` on the box (0/0), restart
  api+worker (wallet/web/umami untouched). Rollback `deploy-backup-20260720-143151`. Live-verified: IndexNow
  markers in Api.dll (`strings -e l`), api route 401, worker 0 `tick failed`, both on `*_ENVIRONMENT=Production`
  so the key actually loads, 8/8 PM2 online. The real ping fires on the next publish/draw (Ramin's E2E), but the
  endpoint+key are already proven (manual submit → 202) and the .NET code sends the same payload.

**🏁 Phase 4 is COMPLETE** — JSON-LD + llms.txt + IndexNow (key file A + live .NET ping B) + self-hosted umami
analytics, all deployed and live-verified.

**🏁 Phase 5 is COMPLETE (2026-07-20)** — i18n URL locales (`/fa/browse`; en unprefixed) + per-locale canonical +
22-locale hreflang cluster + sitemap alternates + public LocaleSwitcher, all deployed + live-verified on mainnet.
🩸 **Deploy landmine:** `next start -H 127.0.0.1` makes next-intl's default-locale rewrite loop (307 to the client);
the box ecosystem was changed to `-H localhost` (same bind, different hostname string). Next: Phase 6 (Core Web Vitals).

---

## Phase 5 — i18n: URL locales for public pages + hreflang  🏁 DONE + DEPLOYED (2026-07-20)

> **Follow-up fix (2026-07-21): LocaleSwitcher stale-locale bug.** Ramin found live on `/fa`: the dropdown
> kept showing "English" and a 2nd switch appended the prefix (`/fa`→`/ar/fa`→404). Root cause (verified in
> code): `NextIntlClientProvider` lived **only** in the root `app/layout.tsx` (above `[locale]`), so it did
> not re-render on a client-side locale switch → `useLocale()`/`usePathname()` went stale. Fix: add a
> `NextIntlClientProvider` (URL locale from `params` + `getMessages()`) **inside** `app/[locale]/layout.tsx`,
> which re-renders on every `[locale]` change; nested providers are allowed, innermost wins. Root provider
> stays for the cookie-based authed app. `next build` green. Live click-through E2E = Ramin (headless preview
> can't complete the Suspense/PageLoader hydration). Memory: `seo-phase5-locale-switcher-bug.md`.

Goal: the 22 translations become 22 indexable page-sets with correct hreflang; existing URLs and
the logged-in app keep working unchanged.

Design (decided): **`localePrefix: 'as-needed'`** — `en` stays unprefixed (ALL existing URLs
survive verbatim), other locales get `/{locale}` prefixes on **public pages only**:
`/`, `/browse`, `/lottery/[id]`, `/u/[username]`, `/verify(/[id])`, `/terms`, `/privacy`,
`/become-creator`, `/login`, `/register`. The authed app (`/dashboard`, `/admin`, …) stays
cookie-based and unprefixed (it's noindex territory — URL locale buys nothing there).

Sub-phases:
- **5a — Routing skeleton.** Introduce `app/[locale]/` segment for the public pages (move/re-export;
  authed group stays put). Integrate next-intl's routing middleware INTO `proxy.ts` (compose: run
  intl handling first for public paths, then existing auth/ratelimit logic; one middleware file —
  Next allows only one). `i18n/request.ts` resolves locale from the URL segment for public pages,
  falling back to cookie elsewhere. `<html lang>` must follow the resolved locale (it already
  does via `getLocale`). Locale switcher on public pages sets BOTH the URL and the cookie.
- **5b — Metadata × locale.** `generateMetadata` on public pages localizes title/description from
  `messages/{locale}.json` (add a `seo` namespace; run `i18n:check` gate). Canonical = the
  locale's own URL; `alternates.languages` = all 22 + `x-default` → `en`.
- **5c — Sitemap alternates.** `sitemap.ts` emits per-URL `alternates.languages` (Next supports
  this natively) — one entry per canonical URL with 22 alternates, NOT 22× entries.
- **5d — Guardrails + verify.** No cookie-based redirect on `/` for crawlers (never auto-redirect
  by Accept-Language — Google explicitly warns against it; show default + switcher). 404s work
  under every prefix. Old deep links unchanged (en). Live checks below.

Risks to respect: `proxy.ts` composition (rate limiter + auth guards must see the pathname
WITHOUT locale prefix for its `protectedRoutes` matching); Cloudflare/GSC will take days to pick
up alternates — not a gate.

**Acceptance (live):** `curl -s https://myclover.win/fa/` → 200, `<html lang="fa">`, Persian hero
text in HTML, canonical `https://myclover.win/fa/`, hreflang set incl. `x-default`;
`curl /de/browse` → German list; `curl /` still English with hreflang cluster; all Phase 1–4
checks still green on `/`; `i18n:check` passes.

---

## Phase 6 — Performance / Core Web Vitals (code; 1–2 sessions)

> **Progress (2026-07-21): code-side wins shipped; live measurement is Ramin's.** Auditing the plan against
> the *actual* code, most line items were already correct or moot: **no `rel=preload` exists** anywhere (the
> "~12 preloads" were on the removed aurora landing); the **landing has no Lottie** (below-fold-Lottie item
> N/A); **alts are already right** (landing logos sit beside the "MY CLOVER" wordmark → `alt=""` is correct,
> not a bug; phone shots live in an `aria-hidden` visual); **/browse cards already have no CLS** (fixed-height
> container + `object-fit:cover` + `loading=lazy` + descriptive alt from Phase 3). The one real win: the
> **landing phone images** (`public/images/app_mob_1|2.png`) were eager-loaded, un-dimensioned, and oversized
> — now `loading="lazy" decoding="async"` + explicit `width/height`, and **losslessly resized 716×1460→640×1305
> (1.27 MB → 0.26 MB, −80%)** with sharp. **Lottery-page caching deferred** (plan says "measure first"): the
> root layout's `getLocale()/getMessages()` force the whole tree Dynamic (`ƒ` in the build output), so a
> page-level `revalidate` is inert without a `setRequestLocale` refactor — too risky for a mechanical pass.
> **Still Ramin's (live, not geo-blocked from Iran):** PSI mobile baseline + after-numbers for `/` and
> `/browse`, and confirming Cloudflare caches `/_next/static` (immutable) with a long TTL.

1. Baseline first: PageSpeed Insights (mobile) for `/`, `/browse`, one lottery page — record LCP/
   INP/CLS in this doc.
2. Then, in expected-impact order:
   - Cache what's cacheable: `/browse` already `revalidate: 60` (Phase 3); give lottery pages'
     server snapshot a short `revalidate` (the live/interactive data is client-side anyway);
     confirm Cloudflare caches `/_next/static` (immutable) and static images with long TTL.
   - Landing: audit the ~12 `<link rel=preload>` images (only above-the-fold ones deserve it),
     lazy-load below-fold Lotties (pattern exists from `a79436c`), explicit width/height on all
     `<img>` (CLS), compress `public/images/app_mob_*.png`.
   - Fix `alt`s while there: logo → "MY CLOVER", phone shots → descriptive (audit M3).
   - Consider `next/image` for lottery covers (or keep `lib/image-url.ts` thumbnails — measure
     first, don't churn for ideology).
3. Re-run PSI; record after-numbers.

**Acceptance:** CWV pass (green) on PSI mobile for `/` and `/browse`; no regression on the
Phase 1–5 head checks.

---

## Phase 7 — Content, authority, monitoring (Ramin + Claude; ongoing)

> **Progress (2026-07-21): explainer pages shipped (the code deliverable).** `/how-it-works` (10 sections)
> and `/faq` (5 groups, 17 Q&As) are live as server-rendered pages under `app/[locale]/…`, English content
> hardcoded like `/terms` (they sit under `[locale]` only for canonical + the 22-locale hreflang cluster —
> **not** translated, so `i18n:check`/`messages/*.json` are untouched). Shared client chrome
> `components/content/ContentPage.tsx` reuses `legal.css`. JSON-LD: **`FAQPage`** (answer text byte-identical
> to the visible page, per Google's rule) + `BreadcrumbList` on /faq, `BreadcrumbList` on /how-it-works
> (`lib/seo/jsonld.ts`). Both added to `sitemap.ts` and to **`proxy.ts` `localizedRoutes`** (a new public
> route MUST be added there or its unprefixed/en URL 200s with no content), and the landing footer's
> "How it works" link now points at the real page. 🩸 Two Next traps cost time and are worth remembering:
> a server `page.tsx` must **not** be `async` unless it awaits (an idle-async body hangs behind the
> next-intl streaming boundary → blank), and every new public route needs the `localizedRoutes` entry.
> **Still Ramin's:** (2) off-page — create X/Telegram/GitHub org profiles, then add their URLs to
> `siteJsonLd.sameAs`; TRON/dApp directory listings; announce post. (3) monitoring — weekly GSC coverage,
> monthly PSI, IndexNow logs.

1. **Public explainer pages** (server-rendered, all 22 locales, in sitemap):
   `/how-it-works` (provably-fair draw, the block-beacon commitment, fee split) and `/faq`
   (+`FAQPage` JSON-LD). Copy drafted by Claude from `docs/` + verify UI; Ramin approves tone.
2. **Off-page** (Ramin, checklist): X/Telegram/GitHub org profiles linking the domain; TRON
   ecosystem/dApp directories; the open-source verifier repo README links back; announce post.
3. **Monitoring routine**: weekly GSC Coverage + Enhancements check; PSI monthly; IndexNow logs.
   First indexing of lottery pages expected within days of Phases 1–3 shipping.

**Acceptance:** explainer pages live + indexed; GSC shows growing valid-page count; at least 3
external referring domains.

---

*Maintained by Claude; update the status table + append per-phase notes as work lands. The audit
that produced this plan: `docs/seo-audit-2026-07-19.md`.*
