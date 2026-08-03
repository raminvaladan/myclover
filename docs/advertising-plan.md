# Paid advertising & user-acquisition plan — MY CLOVER

Drafted 2026-08-03. **Nothing in this document is live.** It is a plan and a shortlist, not a
status tracker of shipped work. Every price below was taken from public vendor pages and industry
write-ups on the date above and **must be re-confirmed with the network's sales rep before any
money moves** — rate cards in this vertical change monthly and minimums are routinely negotiated.

---

## ▶ START HERE — the whole thing in one screen

**The constraint:** Google Ads, Meta, TikTok and Apple Search Ads all classify a paid-entry
lottery as regulated gambling and require a per-country operator licence. That door is closed by
structure, not by creative quality. So this plan only uses networks that knowingly accept the
**gambling + crypto** verticals.

**The insight that changes the budget:** the platform keeps **10%** of an entry pool. A player who
spends $50/month is worth **$5/month** to us. The 2026 iGaming benchmark for a first-time
depositor is **$150–350**. Buying players at market rates in this vertical **never pays back at a
10% rake**. A *creator*, by contrast, pays $20–85/month for a plan, brings their own audience for
free, and every ticket that audience buys pays us another 10%. **So the primary paid objective is
creator acquisition; player acquisition is secondary and only in the geos where creators land.**

**The structural unlock:** the cheapest high-intent inventory that exists for this product
(Adsgram, inside Telegram Mini Apps) and the only official Telegram route both want a **Telegram
destination**, not a website. We do not have one. Building a thin Telegram bot + Mini App wrapper
over the existing web app is the single highest-leverage growth item in this document — see §8.

**Where the first $1,000 goes:** §6. **What must exist before it goes anywhere:** §2 — and §2 is
not optional.

---

## 1. Two funnels, and the cheap one is not the obvious one

| | Player | Creator |
|---|---|---|
| What we earn | 10% of their entries | $20–85/mo plan + 10% of *their whole audience's* entries |
| Value of one, per month | ~$5 at $50/mo spend | $20 (Growth) to $85 (Unlimited), **plus** pool fees |
| Market cost to buy one | $150–350 FTD (iGaming benchmark) | no benchmark — this is a B2B-ish audience nobody else is bidding on |
| Machinery already built | signup, wallet, tickets | application with `CLVR-XXXXXX` promo code, invitations, plans, bonus grants |

**Target CAC, to be treated as a hard ceiling until real data replaces it:**

- **Creator: ≤ $60–100.** Three to five months' payback on the subscription *alone*, before
  counting a single ticket their audience buys.
- **Player: ≤ $3–8.** Anything above that is buying revenue at a loss and must be justified by
  measured repeat behaviour, not by hope.

The creator audience is *Telegram and Instagram channel owners in crypto, betting and giveaway
niches* — people who already run giveaways manually and would rather run them provably-fair and
get paid for it. That is a small, findable, cheap-to-reach audience. It is also exactly who
Telega.io and direct channel deals put us in front of, which is why §3 Tier C does double duty.

---

## 2. Phase 0 — do not spend a dollar before this exists

Paid traffic without attribution is a donation. Every item here is a prerequisite, not a
nice-to-have.

- [ ] **UTM + sub-ID passthrough survives signup.** The landing URL carries `utm_source`,
      `utm_campaign` and the network's click-id macro; the value is persisted on the user row at
      registration. Without this, a source-level blacklist (§7) is impossible and push/pop traffic
      is unbuyable.
- [ ] **Four conversion events defined and fired:** `signup` → `wallet_funded` → `first_ticket` →
      `creator_application`. Optimise on `wallet_funded` at minimum; `signup` is the event fraud
      farms are best at faking.
- [ ] **Postback URL** the networks can call, so bidding algorithms optimise on our real event and
      not on landing-page views.
- [ ] **Verify the referral machinery end to end first.** `public.referrals` and
      `public.lottery_referrals` are both at **0 rows** — the referral path has never carried real
      traffic. It is about to become the attribution backbone; test it with a real click before,
      not after, it is load-bearing.
- [ ] **umami goals.** `stats.myclover.win` is already self-hosted and cookieless — free
      channel-level truth, and the independent counter that catches a network billing us for
      clicks that never arrive (§7).
- [ ] **A tracker** for zone/source-level control on push and pop: BeMob (free tier) to start,
      Keitaro (~$50/mo, self-hosted) if volume justifies it.
- [ ] **The geo blocklist** (§4) written down and applied at campaign creation, not after the
      first invoice.

---

## 3. Platform shortlist

Minimums and prices as published on 2026-08-03; **re-confirm before depositing**.

### Tier A — cheapest and fastest. Start here.

| Platform | Buys | Min deposit | Price entry point | Gambling | Crypto pay |
|---|---|---|---|---|---|
| **Adsgram** | Telegram Mini App rewarded video, interstitial, banner | ~$150 | CPM floor 0.1 TON (~$0.50); premium audiences 0.5–2 TON (~$3.8–16) | yes (crypto/TG-native inventory) | TON |
| **PropellerAds / Monetag** | push, in-page push, popunder, interstitial | $50–100 | CPC from ~$0.005 | yes | yes |
| **RichAds** | push, pop, native, direct-click, **Telegram Mini App formats** (5 variants) | $150 | push CPC from $0.003 | yes, explicitly | yes |
| **ROIads** | push, pop | $250 | push CPC from $0.003, pop CPM from $0.5 | **flagship vertical** | yes |
| **Adsterra** | popunder, social bar, push, native | $100 | market | yes | yes |
| **HilltopAds** | pop, push, video | low | market | yes | yes |

These are self-serve, fund-and-launch-the-same-day platforms. They are also where the junk traffic
lives — §7 is what makes them usable rather than merely cheap.

### Tier B — crypto-audience display & native. Better people, higher price.

| Platform | Min | Price | Note |
|---|---|---|---|
| **Bitmedia** | $100 deposit, ~$20/day | $5–20 CPM | lowest barrier of the crypto-media group |
| **Coinzilla** | from €50/day | $5–20 CPM | premium crypto publishers |
| **Cointraffic** | €500 deposit (sometimes €100), €20/day | $5–20 CPM | highest barrier of the three |
| **Blockchain-Ads** | **$1,000/month** | CPM $2–15, wallet-targeted $20–40; FTD $150–350 | on-chain wallet targeting — the only way to buy "people who actually hold TRX" |

Tier B reaches people who already own crypto and can fund a wallet without a tutorial. That
shortens the funnel dramatically versus Tier A, and it costs 10–30× the CPM. Worth testing *after*
Tier A has proven the landing page converts at all.

### Tier C — direct Telegram channel buys. **The creator-recruiting channel.**

- **Telega.io** — marketplace with vetted-ish catalogs including *Bets & Gambling* and
  *Cryptocurrencies*. Posts from ~$36; reported effective CPM ~$7. ⚠️ Public reviews complain that
  a large share of listed channels are bot-inflated — **cross-check every channel on TGStat or
  Telemetr for view/subscriber ratio and comment authenticity before buying.**
- **Direct deals with channel admins** — cheapest per real reader, no marketplace cut, paid in
  USDT/TRX. And a channel admin who takes our money for one post is a warm lead for the creator
  programme, which already has an application flow built for exactly this person (post a promo
  carrying a unique `CLVR-XXXXXX` code → admin approves).

**This tier is where the creator funnel lives.** Budget it as recruitment, not as media.

### Tier D — official Telegram Ads. Defer to month 3+.

- Direct account: **€2,000,000** minimum. Not a route.
- Via authorised reseller: **€500** normally — but **€5,000 for gambling**, plus roughly **25%
  agency commission**.
- Telegram's own policy **prohibits** gambling, betting and casino ads; crypto is permitted when
  claims are factual and the advertiser is a verified legal entity. Ads point at **Telegram
  destinations**.
- ⇒ Only worth doing once (a) the Telegram Mini App from §8 exists to be the destination, (b)
  there is €5k to commit, and (c) the positioning is *provably-fair crypto raffle platform*, which
  is truthful and survives review, rather than *casino*, which does not.

### Tier E — Instagram & influencers. Direct only, no agencies.

- Agencies quote **$3,000 minimum**, with real retainers at **$10,000–50,000/month**. At our unit
  economics that is not a test, it is a bet. **Skip.**
- Instagram's own ad platform will not take this account either. What works is **buying organic
  placements directly** from micro-influencers (10k–100k followers) in the target geos — $50–300
  per post/story, paid in USDT, negotiated in DMs.
- Same double duty as Tier C: a giveaway-running Instagram account is a creator candidate.

---

## 4. Geo strategy

**Buy:** Brazil, India, Indonesia, Mexico, Colombia, Turkey — the consistently best-converting
gambling geos in 2026, with the volume and the price to match (tier-3 push CPC from ~$0.001; pop
CPM ~$0.66 India, ~$2.84–4.20 Brazil). Second wave: Vietnam, Philippines, Nigeria, Peru.

We already ship **22 languages**, including Português (BR), Türkçe, हिन्दी, Español, ไทย and
العربية — so every one of those markets gets a native-language landing page with **zero new
engineering**. That is a real and unusual advantage; use it in the creative, not just the URL.

**Block, at campaign creation:** United States (and every state), United Kingdom, France,
Australia, Netherlands, and any market where operating an unlicensed paid lottery is a criminal
rather than civil matter. The README's own legal notice applies here: paid-entry lotteries are
regulated, and buying traffic into a jurisdiction we are not licensed for converts a compliance
question into an enforcement one. The blocklist is a launch parameter, not a cleanup task.

---

## 5. Creative angles

What we actually have that competitors do not — lead with these:

1. **"Watch the draw. Then check the maths yourself."** The commit-reveal draw anchored to a
   future block, replayable in the browser. Nobody else in a Telegram raffle ad can say this.
2. **"The prize lands in your wallet, on-chain."** Native TRX settlement, public per-lottery
   wallet, verifiable transaction history.
3. **"It didn't fill? You get every coin back."** Target-based lotteries auto-refund. Risk
   reversal is unusually strong in a vertical people distrust by default — this is the single best
   angle for cold tier-3 push traffic.
4. **"Run your channel's giveaway — and get paid 10% of it."** The creator hook. Route it to a
   creator-specific landing page, not the homepage.

**Do not use:** guaranteed-winnings claims, fake countdowns, fake winner names, "get rich" framing.
These get creatives rejected even on permissive networks, and on the ones that approve them they
buy the exact users who never fund a wallet.

---

## 6. The 90-day budget ladder

| Month | Budget | Allocation | Goal |
|---|---|---|---|
| **1 — test** | **$1,000–1,200** | RichAds $300 · PropellerAds $250 · ROIads $250 · Telega.io / direct channel posts $200–400 | Find out whether *anything* converts. Success = a defensible cost-per-`wallet_funded` on ≥1 source, and ≥3 creator applications from Tier C. |
| **2 — scale + quality** | **$2,000–3,000** | 60% into whatever month 1 proved · Bitmedia $300–500 (Tier B test) · Adsgram $150–300 (only if §8 has shipped) · direct influencer posts $300 | Beat the CAC ceilings in §1 at 3× the volume. Kill anything that cannot. |
| **3 — commit** | **$5,000+** | Either double down on the winning Tier A/B mix, **or** open the Telegram Ads reseller cabinet (€5,000 gambling minimum + 25%) if and only if the Mini App exists and month 2 justified it | One channel that reliably produces creators under $100 and players under $8. |

**Cheapest possible start**, if the number has to be smaller: **$150 on RichAds alone**, one geo
(Brazil or India), one format (push), one creative set, `wallet_funded` as the event. That is a
real test, and it is the smallest one that tells the truth.

---

## 7. Fraud and quality control — the rules that make cheap traffic usable

Tier-3 inventory carries an estimated **20–30% bot traffic**. Assume it, price it in, and enforce:

- **No campaign without sub-ID/zone macros.** A network you cannot blacklist by source is a
  network you cannot buy from.
- **Blacklist rule, decided in advance:** any zone with ≥200 clicks and 0 `signup` is off. Any
  zone with signups but 0 `wallet_funded` across ≥50 signups is off — that pattern is a bot farm,
  not a bad audience.
- **Optimise on `wallet_funded`, never on `signup`.** Signup is the cheapest event to fake.
- **Reconcile every week:** network-reported clicks vs umami sessions. A gap over ~30% means we
  are being billed for traffic that never reached the page. Raise it with the account manager, and
  if it does not close, the network is finished.
- **Cap daily spend per new source at $20–30** until it has produced a funded wallet.

---

## 8. The structural unlock — a Telegram bot + Mini App

Both the cheapest inventory (Adsgram, from ~$150, TG-native audiences already holding TON) and the
only official Telegram route (Tier D) want a **Telegram destination**. A website is a second-class
citizen in that ecosystem and converts like one.

A thin **Telegram bot + Mini App wrapper** over the existing web app — browse open lotteries, buy
a ticket, watch a draw, get a notification when it settles — turns the most expensive acquisition
problem this product has into its cheapest. The hard part is not the UI (the web app already
exists and is responsive); it is **auth**: mapping Telegram `initData` onto the existing Supabase
identity without opening a second, weaker door into the same accounts. That is a security design
question, not a weekend wrapper, and it should be planned as its own initiative.

**Recommendation: scope it before month 2**, so month 2's Adsgram test has somewhere to send
people.

---

## 9. Open questions for Ramin — these block real decisions

1. **Licensing posture.** Which geos are we prepared to operate in, and under what entity? This
   determines the §4 blocklist and whether Tier D is even reachable (resellers require a verified
   legal entity).
2. **Who runs the accounts?** Several networks KYC the advertiser. Personal or company?
3. **Real budget ceiling** for the first 90 days — §6 is written for $1k/month and scales, but the
   ladder changes shape at $10k.
4. **Is the Expo app in the stores, or distributed directly?** If it is in a store, store policy on
   real-money lottery governs and paid install campaigns are a separate plan. If it is direct-download,
   all paid traffic lands on the web app and this document is complete as written.

---

## Sources

Public vendor pages and industry write-ups consulted 2026-08-03. Prices and minimums change —
verify before spending.

- Telegram Ads: [ads.telegram.org](https://ads.telegram.org/getting-started) ·
  [reseller minimums & gambling €5k](https://adsly.pro/guides/telegram-ads-cost-pricing-guide.html) ·
  [gambling policy](https://adsly.pro/guides/telegram-ads-gambling-policy/) ·
  [2026 setup & costs](https://blog.invitemember.com/telegram-ads-in-2026-setup-costs-and-requirements/)
- Telegram Mini App networks: [Adsgram](https://adsgram.ai/verticals/telegram-mini-apps) ·
  [TON Blog on Adsgram](https://blog.ton.org/future-giants-adsgram) ·
  [RichAds — Adsgram alternatives](https://richads.com/blog/5-best-adsgram-alternatives-to-consider/) ·
  [Mobidea — best TG ad platforms](https://www.mobidea.com/academy/best-telegram-ads-platforms/)
- Gambling/push/pop networks: [ROIads — 16 best gambling ad networks](https://roiads.co/blog/16-best-gambling-ad-networks/) ·
  [RichAds — 12 best gambling networks](https://richads.com/blog/best-ad-networks-for-gambling-advertisements/) ·
  [HilltopAds — best iGaming network](https://hilltopads.com/blog/best-igaming-ad-network-for-gambling-advertisers/) ·
  [ROIads review](https://cpvlab.pro/blog/affiliate-networks/roiads-review/) ·
  [cheapest ad platforms](https://richads.com/blog/top-cheapest-advertising-networks/)
- Crypto display/native: [Bitmedia vs Coinzilla](https://bitmedia.io/blog/bitmedia-vs-coinzilla) ·
  [Coinbound — top crypto ad networks](https://coinbound.io/top-crypto-ad-networks/) ·
  [Blockchain-Ads — gambling networks](https://www.blockchain-ads.com/post/top-gambling-ad-networks) ·
  [Flexe — crypto ad networks](https://flexe.io/blog/crypto-ad-networks/)
- Channel buys: [Telega.io catalog](https://telega.io/catalog) ·
  [bets & gambling catalog](https://telega.io/catalog/bets_and_gambling) ·
  [Trustpilot reviews (bot-channel complaints)](https://www.trustpilot.com/review/telega.io)
- Geo & price benchmarks: [ROIads — best gambling GEOs](https://roiads.co/blog/high-converting-geos-for-gambling-campaigns/) ·
  [Remoby — pop CPM by GEO 2026](https://remoby.com/blog/pop-traffic-cpm-rates-2026-geo-benchmarks/) ·
  [RichAds — cheap push traffic](https://richads.com/blog/cheap-push-traffic/) ·
  [15M — tier 1/2/3 CPM](https://15m.com/articles/tier-1-tier-2-tier-3-traffic-which-drives-the-highest-cpm/)
- Influencer pricing: [LuvKaizen — iGaming influencer playbook](https://www.luvkaizen.com/blogs/igaming-influencer-marketing-guide) ·
  [Awisee — gambling influencer agencies](https://awisee.com/blog/gambling-influencer-marketing-agencies/) ·
  [TokenMinds — crypto influencer agency pricing](https://tokenminds.co/blog/top-crypto-influencer-marketing-agencies)
