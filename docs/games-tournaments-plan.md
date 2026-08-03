# Backgammon tournaments — creator-hosted — plan & status tracker

Let a **creator host a backgammon tournament** the same way a creator hosts a lottery: a buy-in,
a prize pool, a provably-fair draw, and a public page where anyone — player or stranger — can watch
the field narrow from the first round to the final and verify that nothing was rigged. Same brand
promise as everything else on MY CLOVER: **provably fair, transparent, verifiable**.

Planned and approved by Ramin **2026-07-31**. **Phases 0 through 7 are built, deployed and
verified.** The initiative's planned scope is complete; what remains is Ramin's (the surface switch,
a live paid registration) plus the stretch items listed at the bottom.

---

## ▶ START HERE — the whole thing in one screen (2026-07-31, end of the Phase 7 session)

**Everything through Phase 7 is DONE and DEPLOYED.** Nothing is half-finished.

**What a creator can do today** — host a backgammon tournament in one of two formats, publish it,
and take registrations (free, or paid up to a 100 TRX ceiling). The platform's own clock seals at
the registration deadline, publishes a commitment, draws a provably-fair bracket once a committed
future TRON block is final, plays every round to a champion, tells each player what happened to them
as it happens, and divides the money with `Σ(in) = Σ(out)` asserted inside Postgres before anything
commits. Anyone can recompute the draw at `/verify/tournament/[id]` and watch the bracket at
`/tournaments/[id]`, in 22 languages, with no account. An operator can inspect any of it at
`/admin/games/tournaments/[id]`.

| Phase | What it is | State |
|---|---|---|
| 0 / 0b | schema, grants, RLS, byes | ✅ deployed |
| 1 | create / publish / register / withdraw / cancel + the allow-lists | ✅ deployed |
| 2 | the provably-fair bracket draw + the public verify page | ✅ deployed |
| 3 | the ENGINE — the bracket plays itself to a champion | ✅ deployed |
| 4 | the MONEY — buy-ins in, prizes/fees/refunds out, balanced in Postgres | ✅ deployed |
| 5 | the PUBLIC live bracket page, 22 locales | ✅ deployed |
| 6 | the SCHEDULED (deadline) format, to 1024, with rescheduling | ✅ deployed |
| 7 | notifications · the AUTHED i18n sweep · fair-play · admin inspector | ✅ deployed |

**🟢 THE SURFACE IS OPEN (Ramin, 2026-07-31).** `games_settings.tournaments.enabled` is now **`true`**
— members see the room, the public pages serve, and the API answers `{"open": true}` to an anonymous
caller. `max_buy_in_sun` is **100 TRX**, so a PAID tournament is now possible; the platform is on
**`nile` (testnet)**, so no mainnet coin is exposed by that yet. ⚠️ **Before the mainnet switch**,
remember the buy-in CHARGE has still never been driven end to end live.

**Live DB right now: ZERO tournaments.** The *"Phase 4 settlement test (testnet)"* row was **deleted**
on Ramin's instruction just before the surface opened. Rationale worth keeping: its four
`tournament_entry` ledger rows carried **no transaction** — the buy-ins were never charged to anybody
— so the row was claiming 4 TRX of income that never arrived, and deleting it made the books more
honest rather than less. Its four `tournament_prize` **transactions were NOT deleted**: those are real,
completed, on-chain credits on Nile in four users' wallet history, and erasing a credit that genuinely
landed would have been the actual lie. `game_wallet_accounting()` was identical before and after.
Restore script (rehearsed inside a rolled-back transaction, 1/4/8 rows back with exact prize amounts):
`/tmp/p4_restore.sql` in the `supabase-db` container.

Phase 6 knobs seeded: `round_window_hours [12,24,48]`, `scheduled_capacities [8…1024]`,
`reminder_lead_minutes 60`.

🔎 **Zero tournaments means the sitemap, `/llms.txt` and the games-hub link all still show nothing —
and that is CORRECT, not stale.** All three are gated on `tournaments.length > 0`, and every read in
`lib/games/tournaments-public.ts` is `cache: 'no-store'`, so there is no cache to be stale. They
appear the moment a creator publishes the first tournament.

> ## 💰 2026-08-03 — THE TWO FEES BECAME THE LOTTERY'S TWO FEES, and the host draws the split
>
> **Live now.** `games_settings.tournaments` on the box reads `rake_bps: 1000`, `creator_fee_bps: 1000`.
> Migration `20260803140000_tournament_fees_match_the_lottery.sql`, applied by hand and verified.
>
> **Why.** Ramin reviewed the host wizard and read the "Your fee" field correctly: it is not a
> question. A LOTTERY here has paid **10% platform / 10% creator / 80% winners** since the first one
> — the live `lotteries` rows carry exactly that — while a tournament took a **5%** rake and asked
> its host to invent their own cut in 0..10%. One product, one question, two answers.
>
> **What changed, and what deliberately did not:**
> - `TournamentSettings.CreatorFeeBps` is new and the request's `creatorFeeBps` is now **ignored**,
>   not validated. The host's cut is the house's number. `/options` publishes it so the form can
>   **state** it — a bar showing where every entry fee goes — instead of asking for it.
> - `TournamentSettings.ValidateCustomSplit` is new: the creator draws their own split (how many
>   winners, what each gets), which is what hosting a lottery has always meant. The four named splits
>   survive as presets. The wire carries `winners: [{place, bps}]`; `prizeSplit` (a name) still works
>   when `winners` is absent, so an older client is not broken.
> - 🚨 **Every existing tournament is untouched.** `rake_bps` and `creator_fee_bps` are snapshotted
>   onto each row at creation and frozen by `game_tournaments_guard()` once it leaves draft. Verified
>   on the box after the migration: all 6 rows still read `500`. **Drafts are the one exception, and
>   deliberately** — `UpdateDraftAsync` now re-snapshots the rake, so a draft reopened in the new form
>   comes back agreeing with what that form just promised.
>
> **The wizard itself was rebuilt** — Ramin's words were "پر از باگ و بی نظمی و زشته". The stepper is a
> filled progress rail instead of three pills; step 1's format cards sit side by side again (the
> `auto-fit, minmax(240px)` could not fit two in a 496px panel, so it silently stacked them); step 3
> is three headed groups on explicit 2- and 4-column grids with the platform's own `<select>` chevron.
> The dialog is 620px, not 560, because step 3's two-column layout turns on at 560 and the panel's own
> padding meant it could never reach it.
>
> 🩸 **Two numeric-field bugs he named are closed at the root, and they are worth carrying forward:**
> a prefilled `0` ends up in front of or behind the number a creator meant, and `type="number"` with a
> `step`/`min`/`max` lets the browser rewrite a typed 20 into an 18. **Every numeric control in the
> wizard is now `type="text"` + `inputMode`, keeps the raw typed string, and never rewrites it** —
> validity is REPORTED, never corrected. That also removes the spinner arrows he asked to be rid of.
> Proven in a static replica harness: 13/13, including `.5` not becoming `0.5` and `1.5.5` losing only
> the second dot.
>
> 🩸 **The ivory skin's rule, broken twice now:** re-colouring `.tn-form input` does **not** re-colour a
> dark slab painted on something that is not an input. `.tn-amount` is a wrapper — that is exactly why
> the entry-fee box was still `rgba(6,17,11,.55)` on an ivory page. Same for `.tn-place`, `.tn-count-b`
> and `.tn-step-dot`. Ask what a surface's BACKGROUND is, not whether it contains a field.
>
> ⚠️ And the stepper's completed dot must be **opaque**: the track is painted under it, so a 10%-alpha
> fill let the line straight through the middle of a finished step. Caught in the harness, not by
> reading the CSS.

> ## 🎛️ 2026-08-03 (later the same day) — the dropdowns and the calendar became ours
>
> Ramin's verdict on the first pass at step 3: *"هیچ فرقی نکرده"*. Correct, and three separate causes.
>
> 1. **The open option list is OS chrome.** I had restyled the *closed* `<select>` — border, radius,
>    our own chevron — which leaves a form that looks like the app right up until you click it and a
>    Windows menu with a blue selection bar appears. `<option>` takes essentially no CSS anywhere. ⇒
>    `components/ui/Listbox.tsx`: button + popup + `role="listbox"`, arrow keys, Home/End, type-ahead.
>    ⚠️ `aria-activedescendant` is **ignored on `role="button"`** — the ARIA 1.2 select-only pattern
>    needs `role="combobox"` on the trigger. **eslint caught that, not me** (`role-supports-aria-props`).
> 2. **The calendar was Chrome's.** `type="datetime-local"` opens the browser's picker. It now uses
>    the **lottery's own `DateTimePicker`**, so a creator meets one calendar on this platform, not two.
>    🩸 That component had *"Time" / "Clear" / "Done" / "+1 day"* hard-coded in English inside a
>    22-locale app — invisible because only the lottery form reached it. New `datePicker` namespace;
>    the lottery form is now localised too.
> 3. **"نامنظم" had a precise cause.** Each `.tn-grid-2` cell is a *stretched* grid item that is
>    itself a grid, so its default `align-content` (`normal` → `stretch`) hands the leftover height to
>    its own auto rows: a 2-child cell pushes its control down by half the slack, the 3-child cell
>    beside it by a third, and the row is visibly crooked with no rule saying so. ⇒ `align-content: start`.
>
> 🩸 **The trap underneath all of it: `.tn-panel { overflow: hidden }`** — deliberate, it rounds the
> 3px accent rail — which clips any absolutely-positioned popup exactly where the last controls on a
> step are. ⇒ `lib/ui/use-anchored-popup.ts` puts both popups in **viewport coordinates**. Same
> lesson `.br-tip` inside `.br-scroll` already paid for. ⚠️ The hook writes coordinates **straight to
> the DOM**, not to state — the state version is what `react-hooks/set-state-in-effect` rejects and
> what `next build` compiles happily.
>
> 🔬 Harness 9/9, and the two that matter are proof rather than assertion: `.tn-panel`'s computed
> `overflow` **is** `hidden`, and the last rung's list is `fixed`, **extends past the panel**, stays
> inside the viewport and matches its trigger's width. Computed colours checked in both skins — option
> highlight is `rgba(28,63,42,.1)` on ivory and `rgba(116,186,149,.14)` in the dark room, **no OS blue
> anywhere**.
>
> 🩸 **A harness lesson worth more than the fix:** the first probes ran synchronously at parse time and
> reported an **80px misalignment that did not exist** — the browser had not finished layout. A second
> measurement disagreed, and *when two measurements disagree one of your conclusions is wrong; go find
> out which rather than picking*. **A harness that measures too early invents bugs, which is worse than
> one that finds none.** ⇒ two `requestAnimationFrame`s.
>
> ⚠️ Small expensive trap: the CSS inside `<style>{\`…\`}</style>` is a **template literal**. One
> backtick in a CSS comment closes the string and the whole file stops parsing.

> ## 🎨 2026-08-03 (third change that day) — the whole section went IVORY
>
> **The rule that had drifted: the dark cloth belongs to the GAME.** A player at a board is at a
> table, so the lobby and `play.css` are deep forest. Everything else is the app's ivory — including
> the tournaments **hub**, which went ivory first. The tournament's own page had stayed dark, so one
> click from the hub landed you on a near-black page. Same product, two skins. Ramin: *«اینم تمش باید
> لایت باشه»*.
>
> 🩸 **The dark theme's accents could NOT be reused, and this is the transferable part.** `#E8C578`
> gold measures **2.5:1** on ivory and `#7FB2E8` blue **2.2:1** — invisible as text. But the same
> gold is still correct as a FILL (a medal, the 3px panel rail). So each hue became **two tokens**:
> `--t-gold` / `--t-gold-ink`, `--t-warn` / `--t-warn-ink`, and for panels `--p-accent` (the rail)
> versus `--p-ink` (the heading). Plus surface tokens so ~110 colour literals could be swept
> mechanically: `--t-sunk`, `--t-veil`, `--t-hair`, `--t-on-accent`.
>
> ⚠️ **`useDarkDashboard()` removed from both pages** — it exists to make the header's black PNG icons
> visible ON a dark page and on an ivory one causes the very bug it was written to fix. And **~60
> lines of dark overrides for `Listbox`/`DateTimePicker` were deleted**: both read the app's own
> tokens, so they were already correct on ivory and those rules were inverting them back. 🎯 *A skin
> override is a liability the day the skin changes.*
>
> ✨ **The draft page was redesigned, not just recoloured.** A `DRAFT` chip is a label, not an answer:
> a **"Not published yet"** card now says who can see it and what Publish does. Slate, not emerald or
> gold — on this page emerald means *registration is open* and gold means *money*, and a draft is
> neither. And the prizes no longer read `0 TRX`: a draft shows what a full field **would** play for,
> with `≈`, quieter, computed from **that row's own frozen fees** — introduced as a projection before
> its numbers are read, because the real division happens in `settle_game_tournament` against money
> that provably arrived.
>
> 🔬 **Contrast harness over 26 text sites: 23 pass / 3 FAIL first time, and all three were real** —
> the draft heading at 4.49:1, the gold panel heading at **2.77:1**, the silver podium at 4.38:1.
> After the fix **26/26**, every one ≥4.5:1, plus a probe confirming **no dark surface survives**.
> Surface stack measured: page `#F6F4ED` → panel `#FFFFFF` → stat tile `#EDEADE` → primary button
> dark green on white at 6.3:1.
> ⚠️ The browser pane would not composite, so **the layout was never seen** — colour and geometry are
> measured, appearance is not.
>
> 🎯 The **14.99%** Ramin spotted was **not a bug**: that draft predates the fee change and carries
> `rake_bps=500` + `creator_fee_bps=999` frozen on its own row. One Edit re-snapshots it to 10/10.

> ## 🌲 2026-08-03 — the PUBLIC bracket became a real tree (stays dark)
>
> Ramin: the public page *«انگار نسخهٔ قدیمیمه … بخشِ bracket هنوز از الگوی قدیمی استفاده می‌کنه»*.
> The theme was not the problem — **the tree was**. It stays dark (it belongs to the public Games
> section) and was rebuilt.
>
> 🩸 **What was there were three independent `display: grid` columns with `align-content: start`.**
> Nothing aligned with anything: round 2's match sat beside round 1's *second* match instead of on the
> midpoint of the two feeding it, and no line was drawn between them. Three lists, adjacent, called a
> bracket. ⇒ Same geometry the authed bracket uses: every round distributes with `space-around` over
> the **same height**, each match `flex: 1 1 0`, so match i of round 2 lands exactly on the midpoint
> of 2i and 2i+1 — no measurement, correct at 8 and at 1024. Connectors are `::after` (outgoing) plus
> a real `<i class="tp-join">` carrying two strokes (incoming); a decided match brightens its own
> edge. Below 820px every connector is hidden — one column is on screen, so a line points nowhere.
>
> ✨ Also: fact labels moved **above** their values (`column-reverse`, so the DOM order still gives a
> screen reader the answer first), the prize pool tile went gold, and a live match gets a gold **left
> rule** instead of a wash — at eight cards a column, four tinted rectangles are noise.
>
> 🔬 Geometry 13/13, contrast 14/14. **And my probe was wrong twice, which is the lesson:**
> 1. It reported the connector stub as "1.6px, want 2px" — but a border known to be `1px` also read
>    `0.8px`. Everything was ×0.8 (dpr 1.25); the CSS was right and the assertion was comparing the
>    *authored* value against the *used* one.
> 2. The contrast pass returned **17.45:1 for every single colour** — it was reading the first three
>    numbers of `rgba()` and **discarding the alpha**, so 40%-alpha text measured as opaque.
>    Compositing alpha over the ground first surfaced a real failure: the micro-labels on `--g-hint`
>    were **3.56:1**. All moved to `--g-muted` (7.05:1) — hierarchy by size and weight, the same call
>    the ivory theme made.
>
> 🎯 **A probe without a control proves nothing.** Both times the control is what showed the tool was
> broken rather than the code.
> ⚠️ The browser pane again refused to composite — `requestAnimationFrame` never fires there, which is
> why probes have to be invoked directly. **The layout was measured, not seen.**

**Read next, in order:** [🏁 Phase 7, as built](#-phase-7-as-built--what-happened-to-you-and-who-can-see-it) ·
[🏁 Phase 6, as built](#-phase-6-as-built--the-scheduled-deadline-type) ·
[▶ What Phase 5 decided](#-what-phase-5-decided-and-what-it-found) ·
[▶ HANDOFF — what is left](#-handoff--what-is-left).

---

**Workflow (strict):** phase-by-phase; at the end of EACH phase → update `.lotto_context.md` +
`README.md` → commit → **wait for Ramin's approval before the next phase**. Ramin tests himself and
ONLY once DEPLOYED — never end a phase asking him to test. Deploys follow
`docs/…` runbook conventions (build + `pm2 reload` are ONE step; `npx eslint app lib` before every
webapp deploy).

> ## 📍 STATUS — 2026-07-31 (🚀 DEPLOYED)
>
> **✅ Phase 7 BUILT — the last planned phase.** Three notification types completing the suite
> (`tournament_eliminated`, `tournament_advanced`, `tournament_payout_paid`, each riding a write that
> was already guarded on being unwritten); the AUTHED i18n sweep, **186 keys × 22 locales**, taking
> every locale to 1,881; `admin_tournament_fair_play()`, which reports entrant pairs sharing an IP or
> a device **and whether the draw put them against each other**; and the admin inspector at
> `/admin/games/tournaments[/id]`, which replaces the finance page's link to the player-facing page.
>
> **⚠️ The gate ran first, and it passed.** A scheduled bracket was played end to end through the
> deployed sweeper for the first time — reminder, board dealt at the appointment, winners carried
> forward, and the step with no coverage at all: **round 2's appointment set 11.994 h out from the
> moment round 2 became live**, with no board dealt for it. Zero errors, every row cleaned up. Full
> write-up in [🏁 Phase 7, as built](#-phase-7-as-built--what-happened-to-you-and-who-can-see-it).
>
> 🩸 **And it fixed a live misuse:** every tournament payout — prize, host fee AND refund — was being
> announced as `game_payout_paid` with an **empty match id**, so a cancelled tournament's refund
> reached the player titled *"💰 Winnings received"*, linking to a match that does not exist.
>
> `dotnet test` **1092** · `i18n:check` green · `tsc` clean · **still DARK**.
>
> ---
>
> **✅ Phase 6 BUILT — the SCHEDULED (deadline) type.** A creator now picks a format. `live` runs in
> one sitting as before; `scheduled` gives each round a 12/24/48-hour window, reaches **1024**
> players, and lets the two players in a pairing **agree an earlier time between themselves**.
>
> **🩸 The design question it hangs on, and the P0 comment it had to overrule.** `scheduled_at`'s P0
> comment said a Type B node's `window_ends_at` was "the end of the round window" — i.e. deal the
> board when the round opens and leave it dealt. **That cannot ship:** a dealt board is
> `game_matches.status = 'matched'`, which is one of `GameMatchService`'s running statuses, so it
> **holds both players' one seat platform-wide**. A 24-hour window would lock two people out of every
> table on this platform for a day. So Type B reads the two columns differently:
> **`scheduled_at` is an APPOINTMENT defaulting to the round deadline, and `window_ends_at` is that
> appointment + the presence window** — the same meaning it has for a live tournament. The board is
> dealt AT the appointment and decided minutes later, which is why `SeatAsync` and `WalkOversAsync`
> needed no changes at all. (The P0 migration is untouched; the corrected comments are re-stated in
> Phase 6's own migration, which is where a correction belongs.)
>
> Migrations `…p6_scheduled` + `…scheduled_notification_types` **applied to the live DB and re-run
> idempotently**. Probe `games_tournaments_p6_scheduled_sql.sql` **26/26**, mutation-tested: open a
> scheduled round with the LIVE arithmetic and checks 15 and 18 go red — *"the appointment is only
> −0.02s after opening"* and *"a pairing due tomorrow was seatable NOW"* — while all 24 others,
> including every control, stay green. `dotnet test` **1061** (was 1017).
>
> **🚀 DEPLOYED 2026-07-31 ~14:15 UTC — `65cf581`. api + worker + web + both migrations.** Backup
> `/home/clover/deploy-backup-20260731-135824`. Pre-flight: no deletions, no dependency change, box
> source byte-identical to `HEAD~1` on all 34 pre-existing changed files, and **both `appsettings.json`
> matched HEAD** before the extract (they are tracked and *are* overwritten by it) — `SupabaseUrl`
> still `https://db.myclover.win` afterwards. BUILD_ID `_5gABwEf6PDw3GGW6N--r` →
> **`dtDQOVBEUOpeeqGdMi0_5`**. 8/8 PM2.
>
> 🩸 **And the live run earned its keep — it found a bug three green gates missed.** A real scheduled
> tournament pushed through the deployed sweeper logged
> `round 1 opened — 1 pairing(s), seated in 86400s then a 300s window` with the appointment **24.00
> hours** out, a 300 s window, and the node still `pending` with no `match_id` — the design working
> exactly as intended. Then, every ten seconds: **`sweep step failed`**.
>
> `make_interval` is declared `(years int, months int, weeks int, days int, hours int, mins int,
> secs double precision)` — every field an INT except `secs`. Dapper sends a C# double as
> `double precision`, so `RemindAsync`'s `make_interval(mins => @lead)` resolved to a signature that
> does not exist and threw **42883 on every tick**. It did not merely lose the reminder:
> `AdvanceAsync` aborts at the failing step, so for a scheduled tournament `SeatAsync` and
> `WalkOversAsync` never ran either.
>
> 🔬 **Why the probe walked past it, which is the transferable part.** A probe replays these
> statements with LITERALS, and `make_interval(mins => 60)` is perfectly legal — `60` is an integer
> literal. The bug lives in the seam between the SQL and the **parameter's CLR type**, the same seam
> that hid the unaliased `min_players` in Phase 3. The probe now replays it with the parameter's real
> type: **22b** asserts `make_interval(mins => <double>)` is refused, **22c** is the control showing
> `secs => <double>` resolves. **28/28.** The fix passes seconds, which sidesteps the distinction and
> matches every other `make_interval` in the file; the other callers in the codebase
> (`CreatorAccessService`, `CreatorInviteService`) use `days =>` with an `int` and were never exposed.
>
> After the fix: **zero** `PostgresException`, `sweep step failed` or `make_interval` lines since the
> restart — in fact zero log lines at all, which is what an idle healthy sweeper looks like. The
> engine-check tournament was deleted (no coin ever moved, unlike the Phase 4 row).
>
> **Still DARK.** `tournaments.enabled` is untouched.
>
> **✅ Phase 5 BUILT — the public live bracket page exists, in 22 languages.** `/tournaments` and
> `/tournaments/[id]` are public, no-login, server-rendered for crawlers and live in the browser: the
> tree round by round, live scores, status colours, a round selector that shows ONE round on a phone
> and the whole tree on a desktop, a player search that lights up one person's path through the field,
> links to every finished match's replay and to the draw verifier. Plus `SportsEvent` JSON-LD, the
> hreflang cluster, `sitemap.ts` and `/llms.txt`.
>
> **Two things it found that were not in the plan** — both written up in
> [▶ What Phase 5 decided](#-what-phase-5-decided-and-what-it-found):
> 1. 🩸 **Realtime was not available and must not be made available.** `REPLICA IDENTITY FULL` is
>    necessary but not sufficient — `anon` has no grant and no policy on `game_tournament_matches`,
>    and granting it would bypass the surface switch, which lives in SQL that RLS cannot see. The page
>    polls instead.
> 2. 🩸 **A cached public read can outlive the thing it read.** Measured, not theorised: with
>    `next: { revalidate: 15 }` a tournament kept being served with `index, follow` **indefinitely**
>    after the API began answering 404 for it. Every public tournament read is now `no-store`.
>
> **Still DARK.** `games_settings.tournaments.enabled` is untouched — the new pages answer
> "not available" until an operator flips it, and nothing anywhere links to or lists them while it is
> false. That was asserted, not assumed (see the acceptance checks below).
>
> **🚀 DEPLOYED 2026-07-31 ~13:15 UTC — `77fc0e4`. Web-only.** Backup
> `/home/clover/deploy-backup-20260731-130839` (`next.tgz` + package + ecosystem + `dump.pm2`).
> Recipe: backup → `git archive HEAD -- webapp | tar -x` → `chown -R clover:clover webapp` →
> `rm -rf .next/types .next/dev` → `npx next build` as clover (detached) → rolling
> `pm2 reload clover-web`. **.NET, the Go wallet, umami and the database were never touched** — the
> commit deletes nothing (no `git archive` no-delete trap), changes no dependency, and
> `ecosystem.config.js` lives at the repo root so a `-- webapp` archive never carries it (md5
> unchanged, verified before and after).
>
> - Pre-flight: box source was byte-identical to `HEAD~1` on **all 30** modified files
>   (CRLF-normalised), and to `HEAD` on **all 37** after the extract.
> - BUILD_ID `-ROZfw4oG7fDc6ctT_JRt` → **`_5gABwEf6PDw3GGW6N--r`**. Build clean, both routes in the
>   table as `ƒ`.
> - Markers `tp-bracket`, `tp-round-chip`, `tp-prize-shared`, `tp-live-dot` each in **4** `.next`
>   files; negative control `tp-brackette` **0**. Copy present in both directions on the box
>   (`messages/en.json` and `messages/fa.json`).
> - Live through Cloudflare: `/tournaments`, `/fa/tournaments`, `/de/tournaments` all **200**;
>   `/fa/tournaments` carries the self-canonical and **46** `hrefLang` entries — the same count as the
>   long-live `/fa/browse`, which is what this app's streamed metadata looks like (there is no static
>   `hreflang=` attribute to grep for; looking for one is how you talk yourself into a bug).
> - **The dark-surface assertion holds in production**: the list shows its empty state in English and
>   Persian, the games hub and `/games/backgammon` offer **no** link, `sitemap.xml` and `/llms.txt`
>   mention tournaments **zero** times, and a direct bracket link answers `noindex, nofollow`.
> - Health: **8/8** PM2 online, worker **0** `tick failed`, and every `error` in the web log dates
>   from **2026-07-29** — none from this deploy. No `pm2 save` (no topology change).
>
> **✅ Phases 0–4 DEPLOYED — the surface is still DARK.** A creator hosts, publishes and takes
> registrations; the platform's clock seals at the deadline, draws once the beacon block is final,
> plays the bracket to a champion, and then **divides the money**. Buy-ins are counted on
> confirmation finality, prizes/host fee/refunds go out pending+retry from the game wallet, and
> `Σ(buy-ins) = Σ(prizes + host fee + rake + refunds)` is asserted before anything commits.
>
> **The money gate is now a CEILING, not a zero:** `max_buy_in_sun` = **100 TRX**. `tournaments.enabled`
> is deliberately untouched — making paid tournaments *possible* and making them *public* are two
> decisions, and only the first belonged to Phase 4. Admins can exercise the whole thing today.
>
> Migrations `…p0_schema`, `…p0b_byes`, `…p1_settings`, `…p3_engine`, `…tournament_tx_types`,
> `…p4_settlement`, proven by the probes in `supabase/probes/` (42/42, 12/12, 17/17 + a two-connection
> capacity race, 17/17, 36/36, **25/25**) — all mutation-tested. Cross-language:
> `npm run tournament:verify-check` (73/73). `dotnet test …ContractTests` (**1017**).
>
> **To open it to members:**
> ```sql
> update public.platform_settings
>    set value = jsonb_set(value, '{tournaments,enabled}', 'true'::jsonb, true)
>  where key = 'games_settings';
> ```
>
> Flipping that switch is what makes the Phase 5 pages reachable; nothing else is waiting on it.
>
> **Next step: Phase 7** — the notification suite, the i18n sweep of the AUTHED surface, fair-play
> flags and the admin inspector.

---

## 🗂 What exists today — the inventory

Everything below is **built, deployed and verified** unless the line says otherwise. A new session
should not have to rediscover any of it.

### Database (applied by hand to the self-hosted stack; nothing tracks migrations — see the runbook)

| Migration | What it did |
|---|---|
| `20260731120000_games_tournaments_p0_schema.sql` | `game_tournaments`, `game_tournament_entries`, `game_tournament_matches`; five tournament kinds on `game_ledger` (+ its `match_id` made nullable, `tournament_id` added, unique index rebuilt); grants, RLS, `game_tournaments_guard()` terms lock |
| `20260731140000_games_tournaments_p0b_byes.sql` | the `bye` node status + `bye_shape` / `played_shape` constraints |
| `20260731160000_games_tournaments_p1_settings.sql` | `games_settings.tournaments` — the allow-lists and the two safety switches |
| `20260801100000_games_tournaments_p3_engine.sql` | the two window knobs; four CHECKs the round-advance depends on; `REPLICA IDENTITY FULL` |
| `20260802100000_tournament_tx_types.sql` | `tx_type` += `tournament_entry`, `tournament_prize` |
| `20260802110000_games_tournaments_p4_settlement.sql` | `settle_game_tournament` + `refund_game_tournament` + `game_tournament_audit`; **the sweep gate learns about tournaments**; `prize_pool_sun` backfill; the buy-in ceiling |
| `20260803100000_games_tournaments_p6_scheduled.sql` | 🏁 P6: the Type B knobs (`round_window_hours`, `scheduled_capacities`, `reminder_lead_minutes`), the proposal columns + their shape CHECK, `reminder_sent_at` + its partial index, and the **corrected** meanings of `scheduled_at` / `window_ends_at` |
| `20260803110000_tournament_scheduled_notification_types.sql` | 🏁 P6: `tournament_round_scheduled`, `tournament_match_reminder`, `tournament_reschedule_proposed` — enum values BEFORE the code that sends them, per the Phase 3 scar |
| `20260803120000_tournament_p7_notification_types.sql` | 🏁 P7: `tournament_eliminated`, `tournament_advanced`, `tournament_payout_paid`. Same rule, third time |
| `20260803130000_games_tournaments_p7_fair_play.sql` | 🏁 P7: `admin_tournament_fair_play(uuid)` — entrant pairs sharing an IP or a real device, **and whether the draw put them against each other**. 🔒 service-role only; it reads `auth.sessions` |

Live state: **0 tournaments** (the Phase 4 settlement test was deleted 2026-07-31);
`tournaments.enabled = true` 🟢, `max_buy_in_sun = 100 TRX`, `round_window_hours = [12,24,48]`,
`scheduled_capacities = [8…1024]`, `reminder_lead_minutes = 60`.

### Backend (`backend-dotnet`)

| File | Role |
|---|---|
| `Clover.Core/Games/TournamentSettings.cs` | the allow-lists (capacities, prize splits, fees, windows), the ladder, `BracketSizeFor` |
| `Clover.Core/Games/TournamentDraw.cs` | 🔒 the provably-fair derivation. **Pure. Mirrored in TypeScript — never change one side alone** |
| `Clover.Api/Services/TournamentService.cs` | create / publish / register / withdraw / cancel / read |
| `Clover.Api/Services/TournamentDrawService.cs` | seal / draw / the public proof. A **null** caller is the sweeper — authorized by construction, since the route always passes a real id |
| `Clover.Api/Services/TournamentEngineService.cs` | 🏁 P3: reflect boards → advance/finish → open a round → seat → walk over |
| `Clover.Api/Games/TournamentSweeper.cs` | 🏁 P3: the 10-second clock the whole thing runs on |
| `Clover.Api/Services/GameMatchService.cs` | 🏁 P3 added `SeatTournamentPairingAsync`, `ReleaseUnplayedTournamentMatchAsync`, `IsSeatedAsync` and the casual-table refusal. **Nothing else in it changed** — a tournament match is an ordinary free match |
| `Clover.Api/Services/TournamentMoneyService.cs` | 🏁 P4: charge a buy-in, book what is owed, send one transfer per row, reconcile against the chain, audit |
| `Clover.Api/Services/TournamentScheduleService.cs` | 🏁 P6: propose / accept / decline an earlier appointment, under the node's row lock. **Forward only, both must agree, a player's press and never the host's** |
| `Clover.Api/Controllers/TournamentsController.cs` | all sixteen routes |
| `Clover.Api/Services/NotificationService.cs` | 🏁 P7 completed the tournament block: eight types now. The three new ones are below the `what happened to you` divider |

**Routes** (all under `/api/v1/games/tournaments`): `GET /` · `GET /options` · `GET /{idOrCode}` ·
`GET /{id}/entries` · `GET /{id}/bracket` *(anonymous)* · `GET /{id}/verify` *(anonymous)* ·
`POST /` · `POST /{id}/open` ·
`POST /{id}/seal` · `POST /{id}/draw` · `POST /{id}/register` · `POST /{id}/withdraw` ·
`POST /{id}/cancel` · 🏁 P6 `POST /{id}/nodes/{nodeId}/propose` · `…/accept` · `…/decline`.

### Webapp

`/play/backgammon/tournaments` (list + host form) · `/play/backgammon/tournaments/[id]` (detail,
register/withdraw, publish/seal/draw/cancel, **the “your next match” card, the bracket, and the prize
breakdown**, polling while running) · `/verify/tournament/[id]` (public, no login) ·
`/admin/games/finance` (tournament ledger rows, linked, plus a Tournament-money panel over
`game_tournament_audit()`) · `lib/games/tournaments.ts` (client) · `lib/games/tournament-verify.ts`
(🔒 the mirror, now carrying `feedFrom`).

**🏁 Phase 5 added the PUBLIC side** — `/tournaments` (the list) and `/tournaments/[id]` (the live
bracket), both under `app/[locale]/tournaments/`, both no-login:

| File | Role |
|---|---|
| `app/[locale]/tournaments/page.tsx` | the list. Server-only, may `await` in its body — no client component holds page data |
| `app/[locale]/tournaments/[id]/page.tsx` | metadata + `SportsEvent` JSON-LD + the Suspense hero. 🩸 Its body awaits **nothing but `params`** |
| `app/[locale]/tournaments/[id]/SsrTournamentHero.tsx` | the crawlable snapshot; `display:none` once the client says so |
| `app/[locale]/tournaments/[id]/PublicBracketClient.tsx` | the live tree, round selector, player search, prize table |
| `app/[locale]/tournaments/tournaments-public.css` | `tp-*`, layered on the public games section's `gx-*` |
| `lib/games/tournaments-public.ts` | 🔒 the credential-free readers. **The header of this file is the Phase 5 rationale** |
| `lib/games/tournament-display.ts` | pure display arithmetic shared by server and browser |

Wired into: `proxy.ts` `localizedRoutes`, `app/sitemap.ts`, `app/llms.txt/route.ts`,
`lib/seo/jsonld.ts` (`tournamentJsonLd`, `tournamentListJsonLd`), `GamesChrome` (a `showTournaments`
prop that defaults to **false**), the games hub, `/games/backgammon`, and a "Public bracket page"
link on the players' own detail page.

**🏁 Phase 7 added the ADMIN side** — the sibling of the matches pair, read-only by construction:

| File | Role |
|---|---|
| `app/(admin)/admin/games/tournaments/page.tsx` | the list. Unfiltered and unpaged on purpose — a tournament is an EVENT, not a feed |
| `app/(admin)/admin/games/tournaments/[id]/page.tsx` | the inspector: terms, commitment, **money per recipient**, fair play, the field, the tree |
| `lib/admin/games.ts` → `listGameTournaments` / `getGameTournament` | the readers. `getGameTournament` wraps the fair-play RPC in its OWN try/catch so a failed read renders as "did not look" rather than as "no signals" |

Reachable from the games hub and from **both** of the finance page's tournament links, which pointed
at the player-facing page until Phase 7 — a page that shows an operator none of the ledger, the audit
verdict or the fair-play signals, and nothing at all while the surface switch is off.

**i18n: the whole feature is translated — public AND authed.** One `tournaments` namespace,
**1,881 keys per locale** across 22 locales, `npm run i18n:check` green. Phase 5 did the public pages
(63 keys); 🏁 Phase 7 did the authed room and the verifier (**186 keys**): `TournamentsClient`,
`TournamentDetailClient`, `CreateTournament` and `TournamentVerifyClient`, every `window.confirm`
string included. ⚠️ 20 of the 22 locales are AI-translated with native review pending, the same
caveat the rest of the platform carries.

Deliberately NOT translated: speed preset names, prize-split names and capacities — they come down
the wire from the server's allow-lists, and a label invented client-side for a term the server owns
is how a lobby ends up offering something the server refuses.

### The checks, and what each one is for

| Command / file | Proves |
|---|---|
| `dotnet test …ContractTests` (**1092**) | the engine, the allow-lists, the draw arithmetic, the topology and placement rules, 🩸 the two silent Dapper traps, and 🏁 P7's round naming — including that the NAME of a round agrees with how many players are in it, at every offered bracket size |
| `npm run i18n:check` | 22 locales × **1,881** keys, same keys, same ICU placeholders and rich-text tags as `en` |
| `npm run tournament:verify-check` (**73**) | C# and TypeScript derive the **same** bracket **and the same tree**, against one shared fixture file |
| `npm run tournament:live-e2e` (**20**) | the deployed endpoint's JSON **keys** match what the browser verifier reads |
| `supabase/probes/games_tournaments_p0_schema.sql` (42) | the schema's constraints, mutation-tested |
| `supabase/probes/games_tournaments_p0b_byes.sql` (12) | bye shapes + the bye arithmetic over every field size |
| `supabase/probes/games_tournaments_p1_service_sql.sql` (17) | the service's own SQL against the real schema |
| `supabase/probes/games_tournaments_p1_capacity_race.sh` | 🩸 the last seat cannot be sold twice — **two live connections**, `--mutant` to see it fail |
| `supabase/probes/games_tournaments_p2_draw_sql.sql` (17) | seal → draw → proof, including the seed-reveal gate |
| `supabase/probes/games_tournaments_p3_engine_sql.sql` (36) | the engine's own SQL over a whole 6-player event, byes and a walkover included |
| `supabase/probes/games_tournaments_p4_settlement_sql.sql` (25) | the money: exact prize arithmetic with a TIED band, the dust, rake + host fee, refunds, the audit and the sweep gate |
| `supabase/probes/games_tournaments_p6_scheduled_sql.sql` (28) | 🩸 that a SCHEDULED round's appointment lands at the **deadline** and not at `now()`, that such a pairing is neither seatable nor forfeitable until it is due, the reminder fires once inside its lead, and accepting a proposal moves the forfeit moment **with** the appointment. Mutation-tested: the live arithmetic on a scheduled round turns exactly checks 15 and 18 red |

---

## 🏁 Phase 3, as built

Everything in the handoff below was built as described. What follows is what it actually decided,
because three of those decisions bind later phases.

### The one design question, answered: one seat per player is platform-wide

The line the answer is drawn along: **the clock never runs against a player the server would not
seat.** Three parts, and all three are needed:

1. **Prevent.** A player holding a live bracket node cannot sit down at a casual table
   (`GameMatchService.RequireNoTournamentRoundDueAsync`, wired into all three casual entry points).
   Without this, a player who wins a quarterfinal and takes a quick game during the break is at
   another table when their semifinal opens — and forfeits it.
   🩸 In `QuickMatchAsync` it is asked **after** the resume branch, deliberately: a player whose
   tournament board already exists should be put back at it, not lectured about it.
2. **Never evict.** Seating goes through `GameMatchService.SeatTournamentPairingAsync`, which takes
   the same per-game matchmaking lock, the same per-player seat lock and the same one-seat check as
   every other entry point. If either player is still finishing a casual match, it returns **null**
   and the node stays `pending` — "not now" is an ordinary answer the sweeper retries, not an error.
3. **Bound it.** The presence window (default 5 minutes, a **setting**) is what stops (2) waiting
   forever. Being at another table is the player's own doing and is exactly what a no-show is, so at
   the window they walk over. If BOTH are elsewhere, the **better seed** advances — from the
   published provably-fair draw, so even the tie-break is recomputable by a stranger.

🎯 **And the branch that keeps the whole thing honest:** if a window closes on a pairing where
neither player is at another table, the platform failed to deal a board (a dark game, a refused
insert). **Nobody is forfeited** — the window is extended and an alert is raised. That is the case
the rule above exists to protect.

Also decided: a pairing seated on the round's clock is announced by notification
(`NotifyTournamentMatchReadyAsync`), because a five-minute forfeit clock nobody was told about is a
forfeit waiting to happen. And the window is stamped on the **whole round in one statement**, so both
players in every pairing are on the same clock to the microsecond.

### 🚨 Placement is a BAND, and Phase 4 inherits an obligation from it

Everyone knocked out in round *r* shares `bracket_size / 2^r + 1`. Both semifinal losers are **3rd**;
nobody is ever 4th. Breaking the tie by seed would pay one of them more because a random draw put
them at seed 2 instead of seed 6 — paying out on a coin flip — and a third-place match would mean a
5th–8th playoff for `top_4`, which is not the tournament anybody entered.

**So a prize split naming places 3 and 4 has TWO players at 3 and none at 4: those slices must be
POOLED and divided equally.** Paying "the player whose placement = 4" pays nobody and silently
strands the money. Pinned as `TournamentEngineRulesTests.TwoPlayersShareThirdAndNobodyIsEverFourth`.

Correct with byes, and that is not a coincidence: exactly `bracket_size / 2^r` players come out of
round *r* whether a node was played or was a bye, so the band is always "one worse than the number
still alive".

### 🔒 The topology rule now lives in one place

`TournamentDraw.FeedFrom(round, slot)` → node (r,s) feeds (r+1, s/2), **even slot → `player_a`, odd →
`player_b`**. The Phase 2 draw had this inline for byes; both callers now share it, and **10 `feeds`
vectors joined the cross-language fixture contract** (`TournamentFixtureTests.FeedsMatch` on one side,
`npm run tournament:verify-check` on the other).

🩸 The drift those vectors exist to catch is JavaScript-only: `slot / 2` on an ODD slot is 0.5. The
mirror floors it; removing the floor turns 5 checks red, which was verified rather than assumed.

### What the migration added, and why each one

`20260801100000_games_tournaments_p3_engine.sql`:

- **`presence_window_seconds` (300) and `round_break_seconds` (60)** — settings, not constants, so an
  operator can tune them after watching a real event. Clamped 30 s…1 h and 0…15 min: a one-second
  window forfeits a field that is sitting right there.
- **Four CHECKs the round-advance depends on.** A terminal node has a winner and is stamped; a
  `ready`/`in_progress` node points at a board; and a **walkover points at no board** — Phase 0's
  comment turned into a rule. That last one matters beyond tidiness: an uncancelled `game_matches`
  row keeps holding both players' seats under the one-seat rule, so the walked-over winner could not
  be paired in the next round and the tournament would stall on a match nobody played. The engine
  cancels the board and clears the pointer in the *same* statement.
- **`REPLICA IDENTITY FULL`** — P5's consumer, landed early because it is free and the alternative is
  a phase that ships a live page which looks finished and is not.
- The live type now shares `scheduled_at` / `window_ends_at` with the scheduled type rather than
  growing two columns that mean the same thing.

### Proofs

| Check | Result |
|---|---|
| `dotnet test …ContractTests` | **1007** (was 984) |
| `npm run tournament:verify-check` | **73/73** (was 61) — includes the new `feeds` vectors |
| `supabase/probes/games_tournaments_p3_engine_sql.sql` | **36/36** on the live DB |

The probe replays every one of the engine's own statements with literals and drives a whole 6-player
event in an 8 bracket — two byes, a board that ends with no result and is replayed, a walkover, then
semifinals and a final — ending at placements `1,2,3,3,5,5`. **Mutation-tested:** dropping exactly one
of the four new constraints flips exactly one check while its control stays green.

### 🩸 And then the LIVE run found two bugs all three of those had walked past

Minutes after the deploy, two real tournaments were written to the live DB and left to the deployed
sweeper. Both bugs live in seams the build, the unit tests and the SQL probe do not cover.

**1. Dapper does not strip underscores, and the column arrived as ZERO.** `SealAsync` selected
`t.min_players` into a property named `MinPlayers`. Nothing matched, the property kept its default
**0**, and `if (entrants.Count < t.MinPlayers)` became unreachable — so a two-player field against a
minimum of four was *sealed and drawn* instead of cancelled and refunded in full. The live log said
it plainly: `sealed: 2 entrants`. The same query's `creator_id` did not map either, which means the
host's own seal button could only ever have 404'd.

Phase 3 did not cause it — Phase 2 did — but Phase 3 made it dangerous, because the sweeper now seals
on a clock and every undersubscribed tournament would have been drawn instead of refunded.

Fixed by **aliasing every snake_case column to its property name** in the three tournament row
queries, *not* by turning on `DefaultTypeMap.MatchNamesWithUnderscores` — that would silently change
how every query in a money platform maps. `DapperColumnMappingTests` reproduces the failure against a
real `IDataReader`, carries the aliased control, and asserts the global setting is off so turning it
on has to be a deliberate argument.

**2. The notification types were not in the enum, so nobody was ever told.** `notification_type` is a
Postgres enum and `NotificationService.SendAsync` deliberately swallows database errors. So
`tournament_match_ready` was refused by the insert, the exception was eaten, and the message reached
nobody — which is worse here than anywhere else in the suite, because that message is the only thing
standing between a five-minute forfeit window and a trap. Migration `20260801110000` adds both values.

**What the re-run then proved, end to end, on the deployed sweeper:**

| | |
|---|---|
| Undersubscribed field | `cancelled` — *"Only 2 of the 4 players needed registered — everyone was refunded in full"*, both entries `refunded` and stamped |
| Round advance | winners fed into the final in the right seats (even slot → `player_a`) |
| Placements | round-1 losers both `3`, `eliminated_in_round = 1` |
| Round open | `round 2 opened — 1 pairing(s), 60s break then a 300s window` |
| Seating | a real board: `stake_sun = 0`, the node's frozen `match_to`, `visibility = link`, and a fairness commitment published |
| Notifications | both players told, naming the opponent and the window |
| Walkover | board cancelled, `match_id` cleared, winner recorded with a reason |
| Finish | `finished` + stamped, champion `1`, runner-up `2`, everyone placed |

🔬 **One of those results looked wrong and was not, and the check is worth keeping.** The walkover
took the *"one player present"* branch when nobody should have been at the board. Rather than assume
`MatchPresence` was lying, the nginx log was read: a real browser had negotiated the hub **eight
seconds earlier** from `/play/backgammon`, because the play page resumes whatever match a player is
in and a tournament board is an ordinary match. The engine was right and the assumption was wrong.

---

## 🏁 Phase 4, as built — the money

Two edges and nothing in between: a buy-in arrives at registration, prizes leave at the end, and the
bracket in the middle never touches coin. All of it lives in the **game wallet**
(`backgammon_wallet`), beside the match stakes and match rake it already held.

### The arithmetic is in Postgres, and it is asserted rather than reported

`settle_game_tournament` and `refund_game_tournament` take the sums under the tournament's row lock
and require, before committing:

```
Σ(tournament_entry) = Σ(tournament_prize + tournament_creator_fee + tournament_rake + tournament_refund)
```

A ledger that cannot be committed out of balance does not need a job to notice that it is. The pool
divided is **what the ledger says arrived**, never `prize_pool_sun` — dividing a number nobody paid is
how a payout exceeds a balance. Rounding always floors and the remainder goes to the **champion**,
never to the house.

### 🚨 The debt Phase 3 handed down, paid: tied placements POOL their slices

Everyone knocked out in the same round finishes level, so both semifinal losers are 3rd and **nobody
is ever 4th**. The rule: *a band of n players tied at placement p covers places p … p+n−1, and those
slices are pooled and divided equally.* Two semifinalists therefore split the 3rd and 4th prizes.

Two things make that safe rather than merely plausible, and both are pinned:

- **The bands exactly tile 1 … bracket_size** — no gap, no overlap
  (`TournamentPrizeBandTests.TheBandsExactlyTileEveryFinishingPosition`). So every place a split can
  name reaches somebody, for every capacity and every split the platform ships.
- **The exact amounts are checked against hand-written numbers** in the probe, not re-derived.

🔬 **And the mutation that taught the most.** Making a band cover only its own place stranded the 4th
prize — and `Σ(in) = Σ(out)` **stayed green**, because the dust rule quietly swept the orphan to the
champion. The ledger balanced perfectly while a slice went to the wrong person.
🎯 **A balance check is not a correctness check.** Only the written-out expected values caught it.

### 🩸 The bug the invariant caught on the first run

`sum()` over `bigint` returns **numeric** in Postgres, so `sum(...) / n` was a numeric division that
never floored — and assigning a numeric to a `bigint` column **rounds**. A band of two sharing an odd
number of sun gave each of them half a sun that did not exist, and the tournament booked out one sun
more than it collected. The assert refused the transaction; nothing could have moved. The fix is two
`::bigint` casts, and the comment beside them says why.

### The other two debts, paid

- **The sweep gate could not see a tournament.** `game_wallet_accounting().owed_to_winners_sun` is the
  only number that limits a treasury sweep of the game wallet, and it was computed from
  `game_matches` alone — so every booked prize would have been invisible to it and carried off as
  revenue. It now also reserves every prize, host fee and refund whose transfer has not provably
  completed. Measured in the probe, **with a control**: a prize whose transfer completed stops being
  owed, so the gate is not simply reserving everything forever.
- **`prize_pool_sun` was never written.** It is now set in the same statement that seals — which *is*
  registration close — so the advertised pool and the field the commitment covers describe the same
  people. It stays an ADVERTISED figure; the division uses the ledger.
- **The admin ledger could not link a tournament row.** `game_ledger` rows with a NULL `match_id`
  rendered with a blank pill and no subject. The finance screen now labels all five tournament kinds,
  links the row to its tournament, and carries a **Tournament money** panel driven by
  `game_tournament_audit()`.

### The money gate is a ceiling now, not a zero

`max_buy_in_sun` = **100 TRX**. Large enough for a real event, small enough that the first one that
goes wrong is a recoverable amount of somebody's money. `tournaments.enabled` is deliberately
untouched: making paid tournaments *possible* and making them *public* are two decisions.

### What the LIVE run proved, on the deployed binary

The probe covers the SQL. This covers the seam between the SQL and the C# — the seam that produced
both of Phase 3's bugs. A 4-player, 1 TRX tournament on Nile, left to the deployed sweeper:

| | |
|---|---|
| Settlement | 1.6 / 1.0 / **0.7 / 0.7** TRX — the tied pair sharing the 3rd and 4th slices, in production |
| Transfers | four broadcast from the game wallet, each booked amount less the 0.5 TRX fee reserve |
| Finality | all four **confirmed on-chain** and stamped by the reconciler |
| The sweep gate | `owed_to_winners_sun` returned to **0** once they completed — so it releases, it does not merely reserve |
| The audit | `game_tournament_audit()` clean |

⚠️ **What was NOT driven end to end, stated plainly:** the buy-in CHARGE itself
(`ChargeEntryAsync`) needs a signed-in user's token, so the entry rows were written directly. Its own
join was replayed with literals and resolves a payer, an amount and a destination; everything
downstream of it ran for real.

### Traps respected

- **Booked on finality, never on broadcast.** A `confirming` buy-in does not count toward
  `min_players`, does not enter the draw, and is never released as if unpaid.
- **The claim row is written before the side effect.** `game_ledger.transaction_id` is set inside the
  row lock, before anything is sent; a second tick finds the row claimed. An UNKNOWN outcome is
  alerted and never retried, because "we did not hear back" is not "it did not happen".
- **A buy-in that confirms too late is still booked**, then refunded. The ledger records what
  happened, not what was supposed to.
- **Its own reconciler and its own transaction types.** The match reconciler joins `game_matches`; a
  tournament transfer has no match, and widening that join would give the match path follow-up work it
  knows nothing about.

---

## ▶ What Phase 5 decided, and what it found

Two of these were not in the plan. Both are the kind of thing that only shows up when you build it.

### 1. 🩸 Realtime was not available — and must not be made available

The Phase 5 brief said `REPLICA IDENTITY FULL` on `game_tournament_matches` was "the realtime
prerequisite". It is a prerequisite, and it is not sufficient. Phase 0's grants say:

```sql
GRANT SELECT (…) ON public.game_tournament_matches TO authenticated;   -- note: not anon
CREATE POLICY game_tournament_matches_read … FOR SELECT TO authenticated …
```

An anonymous `postgres_changes` channel would therefore receive **nothing at all**. Granting `anon`
would make it work — and would also be a hole straight through the surface switch, because
**`games_settings.tournaments.enabled` lives in `TournamentService`'s SQL and nowhere else.** No row
policy knows about it. So a logged-out browser with a direct grant could read a dark tournament's
bracket out of PostgREST while every page correctly reported it absent.

**Decision: the public page POLLS the anonymous API**, on the engine's own 10-second cadence (30 s
while registration is open, and it stops entirely once a tournament is finished or cancelled). Slower
than a subscription, and the only option that keeps a dark surface dark. The `REPLICA IDENTITY FULL`
migration stays — it is correct and it costs nothing.

### 2. 🩸 A cached public read can outlive the thing it read

This one was **measured against a running production build**, not reasoned about. `lib/games/
tournaments-public.ts` originally used `next: { revalidate: 15 }` for the server-rendered pass —
15 seconds of staleness on a spectator page looked free.

What actually happened: once a tournament had been fetched successfully, the page went on serving
that copy **indefinitely** after the API began answering 404 for it. Minutes, not seconds. A
cache-busting query string did not shake it loose. A *never-requested* id rendered "not found"
correctly the whole time — so the not-found logic was never the problem. A failed revalidation does
not evict the last good entry.

That inverts the one guarantee the whole file exists to provide. Switch the surface off, cancel a
tournament, hide it — and the cached page keeps publishing it, **indexed, with `index, follow` in its
head**. "A dark surface must look absent from outside" cannot be true and cached at the same time.

**Decision: every public tournament read is `no-store`.** One API call per render of a page that is
already rendered per request. `/verify/tournament/[id]` has always paid exactly that.

⚠️ **Worth checking elsewhere:** `lib/games/public.ts` still uses `revalidate: 30` for the games
registry, and `app/sitemap.ts` reads it. The same shape is there — a game hidden after being fetched
could linger. It was out of Phase 5's scope and is not known to have bitten anything, but it is the
same mechanism.

### 3. The i18n line, drawn deliberately

The handoff asked for a decision instead of a discovery. It is: **Phase 5 translated its own public
surface and nothing else.** 63 keys × 22 locales for `/tournaments` and `/tournaments/[id]`;
`npm run i18n:check` green. The authed room (`/play/backgammon/tournaments/…`) and the
`robots: noindex` draw verifier stay English and belong to Phase 7's sweep — a URL locale exists for
pages Google indexes, and neither of those is one.

### 4. 🎯 The prize table names EVERY holder of a place

Caught while exercising a finished bracket, and it is the reader-side twin of the Phase 4 lesson
that a balance check is not a correctness check. **Placements tie** — both losing semifinalists
finish 3rd and nobody is 4th — so a `Map<place, entry>` silently drops all but the last one, and the
table would have shown *one* of them beside the *full* third-place slice. That is a false statement
about who was paid what, on a public page.

The value is a **list**, a shared place shows every name, and the amount carries a `shared` tag
because it is the BAND's total, not one person's. The page deliberately does **not** re-derive the
pooled division: that arithmetic belongs to `settle_game_tournament`, and a browser doing it from an
*advertised* pool would be a second opinion about money.

### 5. What was asserted, not assumed

Verified against a running production build with a stub API standing in for the .NET stack (the stub
serves `TournamentService`'s exact JSON shapes; a 6-player field in an 8-bracket is the smallest
shape that carries every node status at once):

| Claim | How |
|---|---|
| Both routes serve, in every locale | `/tournaments`, `/fa/tournaments`, `/de/tournaments`, `/tournaments/{id}` → 200; Persian h1/title/description; canonical + the full 22-locale hreflang cluster + `x-default` |
| The tree renders every status | bye · walkover · finished (+ replay link) · live (+ pulse) · ready · to-be-decided, and round names by DEPTH (Quarterfinals/Semifinals/Final) |
| Money reads correctly | 60 TRX collected − 10% fees = 54 TRX pool → 60/30/10 = 32.4 / 16.2 / 5.4 TRX |
| A tie names both players | `#3 @sara, @darius — 5.4 TRX shared` |
| The player search lights one path | typing `sara` marks exactly the 2 nodes she appears in; the other 5 drop to 0.32 opacity |
| Phone = one round; desktop = the tree | 375 px shows 1 column and the page does **not** scroll sideways; 1280 px shows all 3 |
| It polls, and stops | repeated `(tournament, bracket, entries)` 200s while running; the "updates itself" line and the timer both gone once finished |
| The SEO hero hands over | `ssr-hydrated` flips it to `display:none` once real data lands — exactly one visible `<h1>` |
| JSON-LD parses | `[SportsEvent, BreadcrumbList]` on the detail page, `ItemList` on the list |
| **A dark surface leaks nothing** | with the API switched dark, on the **very next request**: detail → `noindex, nofollow` + zero mention of the title, games hub → no link, `/games/backgammon` → no link, `/llms.txt` → nothing, `sitemap.xml` → nothing, list → empty state |

🩸 One harness trap worth recording: **the Browser pane does not composite frames unless it is
displayed**, so CSS transitions never run and `getComputedStyle` reports the pre-transition value —
and a pending transition outranks even `!important` in the cascade. Four separate "the CSS is broken"
readings were that. Kill the transition (`transition: none`) before trusting a computed value there.

---

## 🏁 Phase 7, as built — what happened to you, and who can see it

Phase 7 is the phase with no new mechanism in it. Every earlier phase added something the platform
could not do; this one closes the gaps around what it already does — telling a player what happened,
saying it in their language, and giving an operator somewhere to look.

### ⚠️ THE GATE FIRST — a scheduled bracket, played through the deployed sweeper

The plan required this before anything was built, and it was the first thing done. A `running`
scheduled tournament with four confirmed entrants, a two-node round 1 and an empty round 2 was
inserted into the live DB with the round-1 appointment 90 seconds out (which is the state a pairing
is left in when the two players **agree** an earlier start — Phase 6's own reschedule outcome, so no
12-hour wait was needed). Everything after that was the deployed binary's own doing:

| what the chain of steps had to do | what the box did |
|---|---|
| remind both players once, `make_interval(secs => <double>)` | `reminder_sent_at` stamped, **0** errors — the Phase 6 fix holds with a real CLR double |
| deal the board **at** the appointment | appointment 14:50:34, seated 14:50:35 and 14:50:36 |
| carry the winners forward | `round 1 → 2, 2 winner(s) carried forward` — even slot → `player_a`, odd → `player_b` |
| 🎯 **set the next round's appointment from the NEW round's open time** | `round 2 opened — 1 pairing(s), seated in 43200s then a 300s window` — **11.994 h** out, exactly `round_window_hours`, window exactly 300 s |
| NOT deal the 12-hour-away board | round 2 stayed `pending` with no `match_id` — two seats not held |
| place the losers | both round-1 losers **placement 3**, `eliminated_in_round` 1 — the band, with nobody 4th |

**Zero** `sweep step failed`, `make_interval` or `PostgresException` lines for the whole run. Every
row was deleted afterwards and the DB verified back to its pre-run state (1 tournament, 4 entries,
0 nodes, notifications back to 110).

🔬 **And the run found something anyway, by accident.** Forcing a dealt board to `in_progress`
directly in SQL — to skip ahead to a result — made the match recovery sweeper void it:
*"could NOT be rebuilt after 0 plies — the transcript is empty"*. That was a probe artifact, not a
product bug, and **both** systems then did exactly the right thing: the recovery sweep refused to
carry a match with no game in it, and the tournament engine took its `pending` + re-deal branch
(*"2 node(s) had their board end with no result and will be replayed"*) and dealt two fresh boards.
A branch that had never been exercised live, proven for free by a mistake. *The lesson is the old
one: when a probe surprises you, find out which of you is wrong before you edit anything.*

### 🔔 The notification suite, completed — and one misuse fixed

Three new types, in their own migration **before** the code that sends them
(`…p7_notification_types.sql` — the Phase 3 scar, honoured for the third time):

- **`tournament_eliminated`** — you are out, and where you finished. Until now the only word a
  knocked-out player got was `tournament_finished`, which fires when the whole bracket ends. Fine for
  a live tournament; in a 1024-player scheduled one it means somebody knocked out on Monday hears
  nothing until Thursday, and the last thing they were told was *"your match is ready"*.
- **`tournament_advanced`** — you are through, and how much of the field is left. **This is the
  "round summary".** A player who wins their round-of-64 match on Monday is carried forward
  immediately and then hears nothing until the WHOLE round completes at its deadline and the next one
  opens — up to two days later.
- **`tournament_payout_paid`** — coin from a tournament has LANDED. Deliberately separate from
  `tournament_finished`: booking a result and moving money are two different facts.

🎯 **Both engine messages ride a write that is ALREADY guarded on being unwritten** — the placement
stamp (`and e.placement is null`, now `returning e.user_id`) and the next round's seat
(`and {col} is null`, now checked for `== 1`). So they fire exactly once per player with no stamp
column and nothing for a sweeper with no memory between ticks to get wrong. The elimination message
is deliberately **suppressed for the final's loser**, who is placement 2 and gets the better
`tournament_finished` seconds later — two messages for one fact is not a suite, it is noise.

🩸 **The misuse it fixed.** `TournamentMoneyService.ConfirmAsync` was sending
`NotifyGamePayoutPaidAsync(who, amount, hash, "")` — the MATCH payout notification, with an **empty
match id**. So a tournament prize arrived titled *"💰 Winnings received"* linked to a match that does
not exist, and **a cancelled tournament's refund arrived under the same title**. The kind cannot come
from the transaction either: `PayOneAsync` inserts prize, host fee and refund alike as
`tx_type = 'tournament_prize'`, so `AnnouncePayoutAsync` reads it from the **ledger** row instead and
gives all three their own wording.

🎯 `TournamentSettings.RoundName(round, rounds)` and `RemainingAfterRound(bracketSize, round)` are new
and pinned by `TournamentNotificationTests` (31 checks). The test that earns its place is
`TheNameOfARoundMatchesHowManyPlayersAreInIt`, which walks every offered bracket size and asserts the
two agree — they are computed by different code, and *"you are into the round of 16 — 8 players
left"* is exactly the kind of sentence that reads plausibly while being wrong.

### 🌐 The AUTHED i18n sweep — the named debt, paid

`TournamentsClient`, `TournamentDetailClient`, `CreateTournament` and `TournamentVerifyClient` had
**zero** `useTranslations` between them. All four now read from the shared `tournaments` namespace —
**186 new keys × 22 locales**, `npm run i18n:check` green at **1,881 keys** each.

- It **shares** the namespace with the public pages rather than opening a second one, so a status name
  and a round name mean the same word in both places (`tournaments.status.*`, `tournaments.rounds.*`,
  `tournaments.node.*` are reused verbatim).
- Every `window.confirm` string is translated. Those are the easiest copy to miss in a sweep and the
  worst to leave behind: a confirmation nobody can read is a button somebody presses anyway.
- **Not** translated, deliberately: speed preset names, prize-split names and capacities. They come
  down the wire from the server's allow-lists, and a label invented client-side for a term the server
  owns is how a lobby ends up offering something the server refuses.
- 🩸 **A four-phase-old lie was deleted while in there.** The list page still carried its Phase 1
  notice — *"drawing the bracket and playing the rounds arrive in the next update… entry is free until
  prize payouts are live"* — above a comment saying it would be removed in Phase 3. Phase 3 shipped
  the engine and Phase 4 shipped the payouts; the notice stayed for four phases, telling every visitor
  the feature did not work. **A note that describes a phase has to be deleted by that phase.**
- 🩸 Two plain helpers (`formatDays`, `nameOf`, `labelOf`) now **take** the translator instead of
  reaching for one — a hook in a non-component is a hook outside a render, which eslint catches and
  `next build` walks straight past. `roundName()` became a `<RoundName>` component for the same reason.

### 🕵️ Fair play — what a tournament-shaped report actually adds

A tournament match **is** an ordinary free match, so the Games Phase 6 dispute queue, verdicts,
`void_game_match` / `award_game_match` and recovery sweep all already apply to it and none of that was
rebuilt. What a bracket adds is a shape a single match does not have: **two accounts can be in the
same field.**

That is the whole difference. Two people sharing an IP in a one-off free match is worth nothing — no
stake, no standing, just a housemate playing a housemate. Two accounts sharing an IP **inside one
bracket** is different in kind: one can dump a match to push the other toward a paid place, and the
money that pays for it comes out of everybody else's buy-in.

⇒ `admin_tournament_fair_play(uuid)` reports entrant pairs that share a login IP or a real device —
**and whether the draw put them against each other, and what happened when it did.** A pair that
never met is noise an operator can dismiss; a pair that met and resolved by **walkover** is the exact
shape of the fraud, because a walkover is how you concede without playing a move anybody can read back
in the transcript. Rows are ordered met-first, then walkovers.

- 🩸 **Server-side sessions are excluded from the device match.** This app is server-rendered, so its
  SSR session refreshes carry a synthetic user-agent that is identical for every user on the platform
  — counting those would report the entire field as sharing a device. The regex is the same one
  `lib/admin/sessions.ts` already uses.
- **It flags, it never acts.** Sharing an address is ordinary: a family, a phone tethering two
  devices, a university, a whole country behind one CGNAT egress. Nothing here voids a match, moves a
  placement or touches money; a verdict is a human decision through the queue that already exists.
- 🔒 ACL **asked of Postgres, not inferred from the file**: `postgres=X/postgres , service_role=X/postgres`,
  with `anon` and `authenticated` both **false**. `auth.sessions` holds an IP and a user-agent for
  every login on the platform.

### 🔎 The admin inspector

`/admin/games/tournaments` (the list) and `/admin/games/tournaments/[id]` (the inspector), siblings of
the matches pair and read-only by construction — the one place a verdict can be given is the MATCH
inspector, which every played node links to.

The two panels that justify the page:

- **Money, per RECIPIENT** — not only as a total. Phase 4's lesson, rendered: a mutation that stranded
  a tied pair's second slice kept `Σ in = Σ out` green the whole time, because a separate remainder
  rule swept the orphan to the champion. *The ledger balanced perfectly while a quarter of the pool
  went to the wrong person.* **A balance check is not a correctness check**, so the invariant is shown
  as an invariant and the "who was paid what" table sits beside it.
- **Fair play**, above — including its own failure message. An admin screen that rendered an empty
  table when the RPC failed would be reporting *"no signals"* when it means *"did not look"*.

It also replaces a placeholder: the finance page's tournament ledger rows linked to the
**player-facing** page, which shows an operator none of the ledger, the audit verdict or the fair-play
signals — and, while the surface switch is off, nothing at all.

### ✅ Proofs

`dotnet test` **1092** (was 1061) · `npm run i18n:check` green, 22 locales × 1,881 keys ·
`npx tsc --noEmit` clean · `npx eslint` clean on every touched file (the one remaining error in
`Header.tsx` is pre-existing at `HEAD` — verified with `git show`) · the fair-play migration validated
inside a rolled-back transaction against the live schema, exercised on the real tournament, and its
ACL read back from `pg_proc`.

---

## 🏁 Phase 6, as built — the scheduled (deadline) type

### The one decision everything else follows from

The plan said Type B gives each pairing "a default start time inside the window", and the P0 schema
comment said `window_ends_at` for Type B was **the end of the round window**. Read together that
means: deal the board when the round opens, leave it dealt until the window shuts.

**It cannot ship, and the reason is one line in `GameMatchService`:**

```csharp
private const string RunningStatuses = "'matched','staking','in_progress'";
```

A dealt board is `matched`. `matched` holds a seat. The one-seat rule is platform-wide. So a 24-hour
round window would lock **both** players out of every table on this platform for a day — including
the casual games the Phase 3 rule already refuses them while a tournament round is due. Phase 3 drew
the line *"the clock never runs against a player the server would not seat"*; this is its twin:
**the platform does not hold a seat a player is not using.**

So Type B reads the two schedule columns differently, and that difference IS the phase:

| | live (Type A) | scheduled (Type B) |
|---|---|---|
| `scheduled_at` | the moment the round opened | the **APPOINTMENT** — defaults to the round deadline (`round opened + round_window_hours`), movable **earlier** by mutual agreement, never later |
| `window_ends_at` | `scheduled_at` + presence window | **the same**: `scheduled_at` + presence window |

The board is therefore dealt **at** the appointment and decided minutes later — so `SeatAsync` and
`WalkOversAsync` are entirely type-blind and were not touched. The round window becomes what a
deadline should be: time to agree a time, with an automatic one if you do not.

Two consequences worth stating because they are not obvious:

- **The round deadline needs no column.** It IS the default appointment, and agreements only move
  earlier, so nothing can be scheduled past it.
- **Accepting a proposal moves `window_ends_at` too.** Moving only `scheduled_at` would agree a start
  two hours out and keep a forfeit moment 24 hours out — twenty-two hours of a dealt board holding
  two seats. The probe checks exactly this (check 24), because it is the failure that would look
  fine.

### What shipped

| Piece | Where |
|---|---|
| the operator knobs: `round_window_hours` `[12,24,48]`, `scheduled_capacities` `[8…1024]`, `reminder_lead_minutes` `60` | `…p6_scheduled.sql` + `TournamentSettings` |
| the proposal (`proposed_start_at`, `proposed_by` + a shape CHECK) and `reminder_sent_at` | `…p6_scheduled.sql` |
| three notification types, in their own file | `…scheduled_notification_types.sql` |
| the format is a NAME, and the capacity list **forks** from it | `TournamentSettings.CapacitiesFor` / `TournamentService.CreateAsync` |
| the appointment arithmetic + the round-opened announcement + the once-only reminder | `TournamentEngineService.OpenRoundAsync` / `RemindAsync` |
| propose / accept / decline, under the node's row lock | 🆕 `TournamentScheduleService` + 3 routes |
| the host form's Format control, and the players' reschedule row | `CreateTournament.tsx` / `TournamentDetailClient.tsx` |
| the public bracket says the format and when a pairing is due | `PublicBracketClient.tsx` + 4 keys × 22 locales |

### The rules the service enforces, and why each one is there

- **Forward only.** Pushing a match back would let two players extend a round the rest of the field
  is waiting on — it hands a 1024-player event's schedule to whichever pairing most wants to stall.
- **Both must agree.** A proposal changes nothing on its own. A time one player picked alone is the
  automatic appointment they already had, except worse: chosen by an opponent.
- **The proposer cannot accept their own proposal.** Otherwise it is a reschedule button, not an
  agreement.
- **Re-validated at acceptance, not only at proposal.** An offer made two hours ago for a time that
  has since passed must not be acceptable, or agreeing would deal a board straight into its own
  walkover.
- **A player's press, never the host's.** A creator who could move somebody's match could decide when
  a player is available to be forfeited — the one thing the provably-fair draw exists to keep out of
  their hands.
- **404, not 403, to a non-participant.** A stranger asking about a pairing should not learn it
  exists. Same rule the read paths already keep.
- **Everything under the node's row lock.** Two players pressing at the same moment is not
  hypothetical — it is the whole point of the feature.

### 🚨 Three messages where the live type needs one

A live round's board arrives while the player is already watching the bracket. A scheduled one puts
somebody on a forfeit clock **up to 48 hours later, at a time they did not choose**. The only thing
that makes that fair is being told when it is (`tournament_round_scheduled`), told again before it
(`tournament_match_reminder`, once, stamped on the row because the sweeper has no memory between
ticks), and given a way to move it (`tournament_reschedule_proposed`, which carries the acceptance in
the other direction too).

The enum values went in **before** the code that sends them, in their own file — the Phase 3 scar:
`notification_type` is an ENUM and `SendAsync` swallows DB errors, so an unknown value is not a loud
failure, it is silence.

### What was asserted, not assumed

- `dotnet test` **1061** (was 1017) — `TournamentScheduledTypeTests` pins the format names, the
  capacity fork, the window allow-list, the fallbacks, and 🎯 that **the reminder lead fits inside the
  shortest offered window** (a property of the two knobs together, so the day somebody adds a 2-hour
  window it fails rather than firing reminders before their round exists).
- Both migrations **applied to the live DB and re-run** — the second run is a no-op.
- Probe `games_tournaments_p6_scheduled_sql.sql` **26/26** on the live DB, and **mutation-tested**:
  open a scheduled round with the LIVE arithmetic and exactly checks 15 and 18 go red — *"the
  appointment is only −0.02s after opening — every board would be dealt at once"* and *"a pairing due
  tomorrow was seatable NOW — it would hold two seats for 24h"* — while all 24 others, every control
  included, stay green. It leaves no rows behind (it raises to roll itself back; verified).
- 🩸 **eslint caught two `Date.now()` calls in render bodies that `tsc` and `next build` both passed.**
  `react-hooks/purity` refuses them, and it is right to — the value changes on a re-render nobody
  asked for. Both were a "is this appointment still in the future" check that bought nothing: a
  pending node's appointment is a true statement either way, and one that has just passed is being
  seated by the sweeper as you read it. Removing the comparison was simpler *and* correct.
- The public page renders the new keys in en/fa/de with the `{when}` placeholder substituted — checked
  in the DOM, not in the HTML, because the raw catalogue entry sits in the streamed payload and
  greping the response finds `{when}` unrendered in every locale.

---

## ▶ HANDOFF — what is left

**Read this first.** Phases 0–7 are built and deployed. **The surface is OPEN** — Ramin flipped it on
2026-07-31, and the two sentences below that still said "DARK" were stale from the moment he did.
**The planned scope of this initiative is finished** — there is no Phase 8 waiting to be started.
What follows is what a next session could pick up, and it is a shorter list than any previous handoff.

### ▶ Nothing is half-finished, and these are the open items

| Item | Whose | Why it is open |
|---|---|---|
| ~~**`tournaments.enabled` is `false`**~~ | ✅ done | Ramin opened the surface 2026-07-31. `{"open": true}` to an anonymous caller. |
| **The buy-in CHARGE has never run end-to-end live** | Ramin's | `ChargeEntryAsync` needs a signed-in user's token. Its SQL was replayed with literals and everything downstream ran for real — but the first genuine paid registration is untested, and it is **the single most valuable thing for Ramin's own test to cover**. |
| **Creator-fee payouts have never moved a coin** | Ramin's | The Phase 4 live test ran `creator_fee_bps = 0`. Same code path as a prize. |
| **A scheduled bracket has never been PLAYED by real people** | — | Phase 7's gate drove one end to end through the deployed sweeper, but the two boards were resolved by SQL rather than by two humans rolling dice. Everything the *engine* does is now proven live; what is not is two players actually meeting at a scheduled appointment. |
| **Live spectating of a bracket match** | next session | The Phase 7 stretch item, not built. The public bracket page is the natural home; it polls today. |
| ~~**One test row lives in the live DB**~~ | ✅ done | Deleted 2026-07-31 before the surface opened — see the START HERE block for what was kept and why. The DB now holds **zero** tournaments. |
| **`prize_pool_sun` is an ADVERTISED figure** | — | The division uses `Σ(tournament_entry)` from the ledger. Both are now shown side by side in the admin inspector. |
| **The `revalidate` shape in `lib/games/public.ts`** | next session | Same mechanism as Phase 5's cache finding, still not investigated. Not a tournaments file — it is the lotteries one — but it carries the identical trap. |

### The one-paragraph state of the world

A creator hosts a tournament in one of **two formats**. *Live* runs in one sitting: rounds back to
back, five minutes to take each seat. *Scheduled* gives each round a 12/24/48-hour window, reaches
1024 players, and lets a pairing agree an earlier time between themselves — with an automatic
appointment at the round deadline if they agree nothing, announced and then reminded. Either way the
platform's clock seals at the registration deadline, draws a provably-fair bracket once a committed
future TRON block is final, plays every round to a champion, and divides the money with
`Σ(in) = Σ(out)` asserted inside Postgres. Anyone can recompute the draw at `/verify/tournament/[id]`
and watch the whole thing at `/tournaments/[id]` in 22 languages, without an account. **Members can
see all of it** — `games_settings.tournaments.enabled` has been `true` since 2026-07-31.
A paid tournament divides its pool **80 / 10 / 10**, the same as a lottery, and the host draws the
winners' side of that themselves (2026-08-03).

### 🚫 What anything touching this must NOT do — the standing list

Every one of these is a rule an earlier phase paid for. They outlive Phase 7.

- **Do not re-derive a pairing or a bracket.** `TournamentDraw` owns it under a cross-language
  contract; `lib/games/tournament-verify.ts` must stay byte-compatible.
- ~~**Do not open the surface.**~~ Done — Ramin opened it 2026-07-31.
- **Do not put a fee back on the host's form.** 10 / 10 is the platform's, matching every lottery
  here; the server ignores a `creatorFeeBps` in the request on purpose (2026-08-03).
- **Do not give a numeric field a prefilled `0`, and do not use `type="number"` with `step`/`min`/
  `max` in the wizard.** Both rewrite what a creator typed. See the 2026-08-03 block at the top.
- **Do not put an authed route under `/tournaments/…`.** That prefix is in `proxy.ts`
  `localizedRoutes`, which matches by prefix and returns **before** the auth check. The authed room is
  `/play/backgammon/tournaments`, under the protected `/play` prefix.
- **Do not add a cache to a public tournament read** without re-reading Phase 5's finding #2.
- **Do not let a scheduled round deal its boards when it opens.** It is the one thing Phase 6 exists
  to prevent, and it is one `make_interval` away at all times.
- **Do not add a notification type in the same migration as the code that sends it.**
  `alter type … add value` cannot run in a transaction and `SendAsync` swallows DB errors, so an
  unknown type is silence rather than a failure. Three migrations now do it right — copy their shape.
- **Do not act automatically on a fair-play flag.** Sharing an IP is ordinary. It is a signal for a
  human reading the adjudication queue, and nothing else.
- **Do not let an admin screen write settlement.** The inspector is read-only; the verdicts live on
  the match inspector and go through the database functions. Two languages writing settlement by hand
  is how they end up disagreeing about somebody's balance.

---


## 📜 Appendix — the original Phase 3 handoff (kept for the record)

Everything below was written before Phase 3 and was built as described. It is retained because its
reasoning about the one-seat rule is still the reasoning the engine runs on.

**Phase 3 is the engine: the part that PLAYS the bracket.** Everything before it produces a drawn
tree that then sits there. Nothing about the money, the draw or the schema needs revisiting.

### What P3 has to build

1. **A `TournamentSweeper`** — a sibling of `MatchClockSweeper` / `GameSettlementSweeper`
   (`Clover.Api/Games/`), registered the same way in `Program.cs`. It advances every tournament on a
   timer: seal at the registration deadline → draw once the beacon block is final → create round-1
   matches → walkovers when a presence window expires → build the next round when a round is
   terminal → finish. **Seal and draw already exist as service methods** (`TournamentDrawService`)
   and are idempotent by status; the sweeper only has to call them on a clock instead of a button.
2. **Creating the `game_matches` row for a bracket node** — with `stake_sun = 0`, the node's frozen
   `match_to`, the tournament's `speed` and `cube_enabled`, both players, status `matched`. Then
   write its id into `game_tournament_matches.match_id` and move the node to `ready`.
3. **The presence window** — Type A gives a pairing ~5 minutes to show up; a no-show is a
   **walkover** (`status = 'walkover'`, `walkover_reason` set). ⚠️ Not a `bye` — see the correction
   above; the two statuses exist precisely so the bracket page can tell them apart.
4. **Round advance** — when every node in round *r* is terminal (`finished` | `walkover` | `bye`),
   write each winner into round *r+1*: node (r, s) feeds (r+1, s/2), **even slot → `player_a`, odd
   slot → `player_b`**. The draw already does exactly this for byes; reuse the rule, do not re-derive
   it.
5. **A "your next match" card** on the tournament page, and the final flipping the tournament to
   `finished` with `placement` written on the entries.

### What P3 must NOT do

- **Do not touch the table, the rules engine, the clock or the settlement path.** A tournament match
  is an ordinary free match; if P3 needs a change there, something has gone wrong with the plan.
- **Do not re-derive a pairing.** `TournamentDraw` owns that, and it is under a cross-language
  contract. P3 reads `game_tournament_matches`.
- **Do not open the surface.** `tournaments.enabled` stays false until the engine can carry a
  tournament from registration to a champion.

### Live gotchas P3 will meet

- 🩸 **One seat per player, platform-wide — and it will refuse to create a tournament match.**
  Verified in `GameMatchService`: *"You are already at a table in {game}. Finish or leave that match
  first."* So a player sitting in a casual game when their round-1 pairing is created cannot be
  seated. **This is the first real design question of P3** and it has to be answered deliberately —
  candidates: hold the node at `ready` and retry (a tournament should not evict someone mid-game),
  refuse to enter a tournament while at a table, or start the presence window only once both players
  are free. Whatever is chosen, the clock must not start against a player the server would not seat.
- 🩸 **`game_tournament_matches` is `REPLICA IDENTITY default (PK only)` — checked, not assumed.**
  A `postgres_changes` subscription filtered by `tournament_id` will silently drop every UPDATE until
  it is `FULL`. The bracket page (P5) is the consumer, but the migration is cheap and belongs to
  whichever phase first subscribes.
- ⚠️ `MatchClockSweeper` already forfeits an abandoned match. A tournament match that forfeits must
  produce a bracket walkover, not a stuck node — the sweeper has to notice `game_matches` reaching a
  terminal state and reflect it upward.
- ⚠️ The worker process reads `DOTNET_ENVIRONMENT`, not `ASPNETCORE_ENVIRONMENT`.

---

## ✅ The undersubscribed field — DECIDED: byes

Two lines of the original plan could not both be true, because single elimination needs a
power-of-two field: *"undersubscribed → cancel + full refund **(no byes)**"* and *"cancel below
`min_players`"*. So what happens when 13 people pay into a 16-slot bracket with `min_players` 8?
Ramin asked for the standard answer on 2026-07-31. **It is byes**, and the reasoning is worth keeping
because it is the same test every future format question should be put through.

| | Rule | Why not |
|---|---|---|
| (a) | Run only on a **full field** (`min_players = capacity`) | On a platform this young almost every early tournament dies at 15/16 and refunds a field that wanted to play |
| (b) | **Shrink** the bracket to the largest power of two ≤ entries, refund the surplus | Refuses people *after* taking their money, and scales the wrong way — a 31-entry field turns 15 payers away |
| **(c)** ✅ | **Byes**, assigned by the provably-fair draw | Nobody who paid is turned away. This is what every real tournament does |

The usual objection to a bye — whoever hands them out can steer the bracket — does not apply here:
the byes fall out of the **same commit-reveal + future-TRON-block permutation** as the pairings, so
neither the creator nor the platform can choose who gets one and a stranger can recompute every one.
That is stronger than the real world, where byes go to top seeds by a committee's ranking.

**The rule, for P3 to implement:**

```
N = entries `confirmed` at registration close
N < min_players  ⇒  cancel + full refund          (unchanged — the target-lottery shape)
otherwise  bracket_size B = the SMALLEST power of two ≥ N     (never the largest ≤ N)
           byes = B − N, placed in round 1, one per slot, chosen by the fair permutation
```

Two properties that are provable rather than hoped for, checked for **every field size from 4 to
1024**:

- **`B − N < B/2` always.** B is the smallest power of two ≥ N, so N > B/2. Byes are therefore always
  fewer than the round-1 slots, which means **no round-1 node is ever empty** — every node has at
  least one real player and there are no phantom matches. The tightest case is N = 513: 511 byes into
  512 slots, i.e. exactly one real round-1 match, which is precisely the standard "play-in round"
  shape arrived at by arithmetic rather than by a special case.
- **Nobody who paid is ever turned away.**

> ### 🩸 Correction (Phase 2): two byes CAN meet in round 2
>
> The Phase 0b migration's header, this section as originally written, and a test name all claimed
> that *"two byes can never meet in round 2"*. **That is false**, and it was an overreach from the
> true statement above — "every bye gets its own round-1 slot" does not imply "no two of those slots
> feed the same round-2 node".
>
> The counterexample: **11 players in a 16 bracket**. Byes go to seeds 1–5, and the nodes holding
> seeds 4 and 5 are adjacent, so their winners meet in round 2 with neither having played. Phase 2's
> live probe reproduced it on the box's own 10-user field: **2 round-2 nodes where two byes meet**.
>
> This is ordinary — every real tournament with a small field does it — and Phase 3 needs no special
> handling for it. It is written down because a comment claiming a guarantee that does not hold is
> worse than no comment: somebody eventually relies on it. Pinned as
> `TournamentDrawTests.TwoByesCanMeetInRoundTwo` so it cannot be un-learned. The applied migration's
> comment is left as-is (never edit an applied migration); `TournamentDraw.FirstRound` carries the
> correction where the code is.

🚨 **A bye is not a walkover.** A walkover is "both players were known and one did not show"; a bye is
"there was never an opponent". Same outcome, opposite facts, and only one of them is somebody's
fault. They are separate statuses on `game_tournament_matches` and must stay that way.

*Seeding note for later:* the world standard gives byes to the **top seeds**. MY CLOVER has no rating
system, so the draw is uniform and so are the byes — the fairest thing available without ratings, and
the only one that stays verifiable. Revisit if ratings ever ship.

---

## The one idea everything hangs on

**Tournament matches carry no stake (`stake_sun = 0`). The money lives only at the edges:**

1. **Entry (buy-in)** — a real on-chain payment at registration, exactly like buying a lottery
   ticket, counted only on **confirmation finality** (never on broadcast — see
   `docs/ticket-confirming-lifecycle.md`).
2. **Prizes** — paid from the games wallet at the end with the **pending + retry** machinery the
   draw-fee payouts already use.

Everything in between — dice, clocks, forfeits, the cube, recovery, disputes — is the existing
match engine, unchanged. No per-match escrow, no holds spanning days, no new settlement math inside
a match. A cancelled/undersubscribed tournament refunds exactly like a target-based lottery refunds.

## What is reused as-is (none of this is touched)

| Piece | Where |
|---|---|
| Server-authoritative rules — illegal moves impossible | `Clover.Core/Games/Backgammon/BackgammonRules.cs` |
| Provably-fair dice: commit-reveal + future TRON block anchor | games P4 migration + `BackgammonFairness.cs` |
| Match to N points, doubling cube, Crawford | match-play initiative (all 11 phases live) |
| Clocks; **only the clock takes a game away**; reserve → forfeit | games P6 + `MatchClockSweeper` |
| `void_game_match` / `award_game_match` — the ONE settlement path | games P6 migration |
| Dispute queue + admin adjudication + approval workflow | games P6 + admin panel |
| One seat per player, platform-wide | match-play initiative |
| Replay viewer + public match verify page | games P7–P9 |
| Creator gating (only creators may host) | Creator Access initiative |
| On-chain entry with finality + refund machine | lottery ticket lifecycle |
| Payout pending + retry | draw-fee payout retry-fix |

## Grounding in the real world (researched 2026-07-31)

- Live tournament standard (WBGF/USBGF/UKBGF): clock reserve **2 min × match length + 12 s
  delay/move**; early rounds 7–11 pts, big events start 13–15 and add 2 pts per round; a festival
  runs 3–5 days with 32–128 players.
- Online, two established modes: **one-sitting real-time events** (an afternoon, short matches,
  16–64 players) and **deadline-per-round events** (USBGF Online Tournament Series: 2 weeks per
  round, Rapid 5 days; miss the window → walkover). Large fields are ALWAYS run as deadline rounds —
  nobody plays 1000 players in one sitting.

## Product shape — two tournament types, chosen at creation

**Type A — Live (one-sitting).** Capacity 8/16/32/64, rounds back-to-back with a short break,
matches 1–5 pts on the existing speed presets. Whole event ≈ 1–3 hours. **This is the launch type.**

**Type B — Scheduled (deadline rounds).** Capacity up to 256/512/1024. Creator picks a round window
(12 h / 24 h / 48 h). Each pairing gets a default start time inside the window; the two players may
agree on an earlier one. No-show or expired window = walkover via the existing clock — no new
adjudication logic. A 1024 field at 24 h/round ≈ 10 days. Ships **after** the live type, on the same
schema (`tournament_type` + deadline columns exist from Phase 0).

**Format:** single elimination first (Swiss / double-elim later on the same skeleton). Match length
ladder per round — early rounds short (3–5), semifinal 7, final 7–11 — mirroring the worldwide
"longer as you go deeper" custom.

### Defaults Ramin approved implicitly — all three are now BUILT as described

1. **The creator cannot play in their own tournament** — the draw is provably fair, but perceived
   trust matters as much as actual trust.
2. **Below `min_players` at the registration deadline → cancel + full refund** — exactly the
   target-based-lottery refund shape. ✅ *Refined 2026-07-31:* the original "(no byes)" is **reversed**
   — above `min_players` the field always plays and a non-power-of-two count is filled out with byes
   from the provably-fair draw. See *The undersubscribed field* above; nobody who paid is ever turned
   away.
3. **Creator fee** — a percentage of entries, capped, locked at creation, like the lottery's
   per-lottery fee split. Platform rake alongside it, also locked at creation.

## Anti-cheat layers

1. **Dice** — already provably fair per match.
2. **Moves** — server-authoritative; the client only proposes.
3. **The bracket draw itself is provably fair** — the same commit-reveal + future-TRON-block
   mechanism the dice use, so neither the creator nor the platform can steer pairings, and a public
   verify page (Live-Glass-Draw style) lets a stranger recompute the seeding.
4. **Creator excluded from their own event** (default #1 above).
5. **Multi-accounting** — one platform-wide seat already; one entry per user per tournament;
   same-IP/device pairs get **flagged to admin** (never auto-blocked).
6. **Collusion / bots** — full transcripts + replays already exist; a later phase adds a
   move-quality + timing report feeding the adjudication queue. Stated honestly: perfect bot
   detection is unsolved everywhere; deterrence = entry cost + public transcripts + adjudication.

## Schema sketch (Phase 0 makes this concrete)

- **`game_tournaments`** — creator, game, title/cover, `tournament_type` (`live`|`scheduled`),
  status (`draft` → `registration` → `drawing` → `running` → `finished` / `cancelled`),
  `buy_in_sun`, capacity, `min_players`, network, match-length ladder (jsonb), cube on/off, speed
  preset, registration window, `starts_at`, round window (Type B), prize split (jsonb, locked),
  creator-fee/rake bps (locked), draw commit/reveal + beacon columns, `prize_pool_sun`.
- **`game_tournament_entries`** — tournament, user, status
  (`pending_payment` → `confirmed` / `refunded`; then `eliminated` / `winner` / `runner_up`…),
  payment tx ref, seed position (written by the draw).
- **`game_tournament_matches`** — tournament, round, slot, → `game_matches.id`, walkover flag.
  Bracket topology is derivable from (round, slot); matches are created **pre-matched** with both
  players and `stake_sun = 0`.
- **`game_ledger`** gains entry kinds: `tournament_entry`, `tournament_prize`,
  `tournament_refund`, `tournament_creator_fee`, `tournament_rake` — games money stays separate
  from lottery money in accounting.
- **Grants:** the standing recipe — **REVOKE FIRST**, then column-scoped GRANT; RLS for public
  reads only; draw secret column service-role-only like `server_seed`.

## Engine

A **TournamentSweeper** (sibling of `MatchClockSweeper` / `GameSettlementSweeper`) advances every
tournament state: close registration (or cancel+refund below `min_players`) → execute the draw →
create round-1 matches as `matched` → presence window (Type A ~5 min; Type B the round window) →
walkovers via the clock → when a round's matches are all terminal, build the next round → final
settles → payouts. Players play on the existing table at `/play/backgammon/...` — **zero table
changes**.

## Phases — FINAL

- **P0 — Schema. ✅ DONE, applied to the live DB, inert.** The three tables + the five ledger kinds +
  grants/RLS, `tournament_type` and deadline columns from day one. Status CHECKs, indexes, comments.
  Three judgement calls worth carrying forward:
  - **Payment state and tournament progress are two columns, not one.** The sketch ran
    `pending_payment → confirmed → eliminated | winner` through a single `status`; written that way,
    knocking a paid player out erases the record that they paid. `status` is now the money lifecycle
    alone (`pending_payment → confirming → confirmed | refunded | withdrawn`, the lottery ticket's
    names) and `placement` / `eliminated_in_round` carry progress.
  - **"Locked at creation" is enforced, not described.** `game_tournaments_guard()` freezes the
    advertised terms — buy-in, fees, split, capacity, type, clock, ladder — the moment a tournament
    leaves `draft`, and refuses a prize split that does not sum to exactly 10000 bps.
  - **The `game_ledger` unique index had to be rebuilt.** It was
    `UNIQUE (match_id, kind, user_id) NULLS NOT DISTINCT`; with `match_id` NULL on every tournament
    row it would have read one user's buy-in in two different tournaments as the same entry and
    refused the second — permanently, and looking like a duplicate payment. It now carries both
    subjects. This is mutation-tested in the probe (restore the old index ⇒ the check goes red).
- **P0b — Byes. ✅ DONE, applied, still inert.** `20260731140000_games_tournaments_p0b_byes.sql` adds
  the `bye` status and pins the shape of every node: a bye is one player and no opponent, and
  anything played (or walked over) has two. See *The undersubscribed field* for the decision.

### Both networks, always

A tournament stores its `network` and the terms lock freezes it at creation, exactly like a match.
The platform network switch (`platform_settings.current_network`) only decides what a **new**
tournament defaults to — it never moves an in-flight one's money, and testnet and mainnet
tournaments coexist without either being aware of the other. So the current testnet setting is just
where the platform is standing today; nothing in this initiative needs revisiting when it moves to
mainnet.
- **P1 — Create, register, refund. ✅ DONE + DEPLOYED, dark.** Creator-only creation form, public
  tournament pages at `/play/backgammon/tournaments[/id]`, registration under a row lock, withdraw,
  and cancel-with-release. `TournamentService` + `TournamentsController` + `TournamentSettings`.
  - 🚨 **The money gate is a SETTING, not an `if`.** `games_settings.tournaments.max_buy_in_sun` is
    **0**, and the API refuses any buy-in above it. Expressing "money may not enter a system that
    cannot pay it out" as an operator-visible ceiling means P4 lifts one row rather than hunting a
    condition in C#, and nobody deletes it in a refactor without knowing what it was.
  - 🚨 **The surface ships DARK** (`tournaments.enabled = false`, admins bypass). P1 has no engine,
    so a filled bracket would sit there; opening it before P3 would advertise a race with no track.
  - **Every term is an allow-list, including the prize split.** A creator sends the NAME `top_3`,
    never basis points — the same discipline the clock and the match length already follow, applied
    to the one term that divides other people's money. A split may pay at most **half** the field:
    paying someone knocked out in round one is a partial refund with extra steps.
  - 🩸 **Registration is decided under `SELECT … FOR UPDATE` on the tournament row.** Count-then-insert
    lets two simultaneous registrations both read 15-of-16 and both take the last seat. Proven with
    two live connections (`games_tournaments_p1_capacity_race.sh`): with the lock, B dies on
    `lock timeout … while locking tuple in relation "game_tournaments"`; with `--mutant` (lock
    removed) **both take the same seat and a 4-seat bracket ends up with 5 players**.
  - **Withdraw DELETES an entry that never cost anything** (so the player can change their mind
    twice — the unique index would otherwise block re-entry) and never touches one that did. The
    condition is written as "nothing was ever paid", not "the tournament is free", so it stays
    correct in P4.
  - 🔬 **`TournamentSettingsTests` carries its own control, and the control is the point.** The
    migration seeds exactly the values `TournamentSettings.Defaults` holds — deliberately, so an
    unconfigured platform behaves like a configured one — which means a reader that silently fell
    back to the defaults would pass a test that just asserts the production blob's values. It was
    verified: with `FromPlatform` mutated to always return `Defaults`,
    `ReadsTheLiveProductionBlob` stayed **green** and only
    `TheBlobIsActuallyRead_NotSilentlyFallenBackFrom` — which mutates a value away from the default
    and requires the change back — went red. Keep that test when editing this file.
- **P2 — Provably-fair bracket draw + verify. ✅ DONE + DEPLOYED, still dark.** `TournamentDraw`
  (pure, in Core) + `TournamentDrawService` + `POST seal` / `POST draw` / `GET verify` + the public
  page at `/verify/tournament/[id]`.
  - **Seal and draw are separate calls, and that separation IS the mechanism.** Seal publishes
    `SHA256(seed)` and a hash of the field, and commits to a TRON height **not yet produced**. Draw
    refuses until that block is final and says so. Doing both at once would let the platform generate
    a thousand seeds, look at the bracket each produces, and keep the friendliest.
  - **The draw re-derives the entries hash before seeding and refuses if the field moved** since the
    seal. A commitment nothing checks is decoration.
  - 🔒 **Golden vectors are a cross-language CONTRACT.** `webapp/lib/games/tournament-fixtures.json`
    is generated from the C# and **both** sides are held to it — `TournamentFixtureTests` and
    `npm run tournament:verify-check` (61 checks). A golden generated per language only proves each
    equals itself. The check includes a mutation: swap two players in the proof and the *bracket*
    check must go red while the *commitment* check stays green.
  - **The seed is revealed by the QUERY, not by a branch**:
    `case when t.drawn_at is not null then t.server_seed end`. Before the draw the value is not
    selected at all, so no code path exists that could be edited into leaking a sealed bracket.
  - Byes advance into round 2 at draw time — a bye's winner is known the moment the bracket exists,
    and leaving it to the engine would render an incomplete tree for no reason.
  - 🎯 **`npm run tournament:live-e2e` closes the last gap.** The fixtures prove both languages derive
    the same bracket; the contract tests prove the C# does. Neither proves the thing *in between* —
    that the JSON the API actually serves carries the KEYS the browser verifier reads. A renamed
    field there fails silently and renders "does not check out" over an honest draw, which is the
    worst failure this feature has. So the script writes a real drawn tournament to the live DB, asks
    the deployed endpoint for its proof, runs `verifyTournamentDraw` on exactly that response, and
    deletes everything. 20/20 at 8 players (no byes) and at 5 (three byes) — including that a SEALED
    tournament's endpoint publishes the commitment and **not** the seed.
- **P3 — Tournament engine, live type end-to-end. ✅ DONE + DEPLOYED, still dark.**
  `TournamentSweeper` + `TournamentEngineService` + `20260801100000_games_tournaments_p3_engine.sql`,
  pre-matched rounds, presence window, walkovers, round advance, placements, `GET /{id}/bracket`,
  the "your next match" card and a bracket on the tournament page. Free live tournaments are playable
  start → champion. See [Phase 3, as built](#-phase-3-as-built) for the three decisions it made.
- **P4 — Prize settlement. ✅ DONE + DEPLOYED, still dark.** Buy-ins on finality, prizes/host
  fee/refunds pending+retry from the game wallet, `settle_game_tournament` /
  `refund_game_tournament` / `game_tournament_audit`, admin visibility, and the buy-in ceiling raised
  from 0 to 100 TRX. All three inherited debts paid — tied placements pool their slices, the sweep
  gate reserves tournament money, `prize_pool_sun` is written at seal. See
  [Phase 4, as built](#-phase-4-as-built--the-money).
- **P5 — The public live bracket page. ▶ NEXT.** `/tournaments/[id]`, no login: the tree from first
  round to final, one column per round, live scores (`score_a`/`score_b`), status colours
  (upcoming / 🔴 live / finished / walkover / bye), realtime, round selector + player search +
  "highlight this player's path" for big fields, mobile-first, links to finished-match replays and
  the draw verify page. SEO (JSON-LD event, the two public-page Next traps respected) + locales.
  - ✅ **The data layer is already there:** anonymous `GET /{id}/bracket`, `REPLICA IDENTITY FULL`,
    and an authed renderer to borrow from. P5 is mostly a PAGE.
  - 🚨 **The whole tournament surface is English-only** — zero `useTranslations`, zero keys in
    `messages/en.json`. Fine while dark; not fine on a public indexed page. Decide the scope
    deliberately — see the handoff.
- **P6 — Scheduled (deadline) type.** Round windows, default match times, mutual-agreement
  rescheduling inside the window, reminders/notifications, walkover at window expiry. Capacities
  to 1024.
- **P7 — Polish & fair-play.** Notification suite (only `tournament_match_ready` and
  `tournament_finished` exist), the i18n sweep if P5 did not do it, same-IP/device flags for admin,
  move-quality + timing report into the adjudication queue; **stretch:** live read-only board
  spectating for bracket viewers (replay board fed by the live state stream — leaks nothing the
  players don't already see; `server_seed` stays hidden until terminal).
  - Also unbuilt and unowned: an **admin tournament inspector** (`/admin/games/tournaments/[id]`),
    the way `/admin/games/matches/[id]` exists for matches.

## Traps this initiative must respect (from the project's scar tissue)

- Book entries on **finality**, never broadcast; make every money mutation assert that it mutated.
- Write the claim row **before** the side effect on every payment path.
- New tables: **REVOKE first**, then column-scoped grants; new functions: revoke EXECUTE from
  `anon, authenticated`.
- Filtered realtime UPDATE subs need **REPLICA IDENTITY FULL**.
- `pm2 reload` does not refresh an open tab; a silent `.subscribe()` dies forever.
- `npx eslint app lib` before every webapp deploy; `next build` + `pm2 reload` are one step.
- Authed play routes live under **`/play/…`**; public marketing under `/games`; new public pages
  hit the two Next traps recorded in the SEO initiative, and belong in `sitemap.ts` + `/llms.txt`.
- 🚨 **This surface is English-only.** Phases 1–4 hardcoded every string. The platform ships 22
  locales; a public page in one of them undoes the SEO initiative's locale URLs.
- 🩸 **Dapper does not strip underscores** — alias every snake_case column `as PropertyName`, or it
  silently arrives as 0/null. It killed the undersubscribed cancel+refund branch once already.
- 🎯 **A balance check is not a correctness check.** `Σ(in) = Σ(out)` stayed green while a mutation
  sent a prize to the wrong player. Assert per-recipient values on any allocation path.
- Dark pages in `(dashboard)` need `useDarkDashboard()`.
- The dev box must never probe the rollback-only cloud stack — the live DB is
  `db.myclover.win` (self-hosted).
