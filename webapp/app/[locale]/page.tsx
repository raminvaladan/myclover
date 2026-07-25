import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import Landing3D from '@/components/landing3d/Landing3D'
import type { Landing3DCopy } from '@/components/landing3d/copy'
import JsonLd from '@/components/seo/JsonLd'
import { siteJsonLd } from '@/lib/seo/jsonld'
import { localizedAlternates } from '@/lib/seo/hreflang'
import '@/app/landing3d.css'

// THE landing page — the 3D blockchain-globe design (previewed at /landing-3d,
// promoted here after approval; the old aurora landing was removed).
// Copy comes from the next-intl `landing` namespace (22 locales). t.raw() is
// used for every string so the inline <em>/<b>/<br></br> tags survive verbatim
// for renderRich() in Landing3D; none of these strings carry ICU variables.
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  const t = await getTranslations({ locale, namespace: 'landing' })
  // Localized meta description from the hero copy (strip the <b>/<em> rich-text tags the page renders).
  const description = (t.raw('hero.sub') as string).replace(/<\/?[a-z]+>/gi, '').slice(0, 155)
  // Self-canonical per locale + the 22-locale hreflang cluster (+ x-default → en). SEO Phase 5b.
  return { description, alternates: localizedAlternates(locale, '') }
}

export default async function Home() {
  const t = await getTranslations('landing')
  const raw = (key: string) => t.raw(key) as string

  const copy: Landing3DCopy = {
    srSummary: raw('srSummary'),
    nav: {
      howItWorks: raw('nav.howItWorks'),
      features: raw('nav.features'),
      stats: raw('nav.stats'),
      browse: raw('nav.browse'),
      games: raw('nav.games'),
      signIn: raw('nav.signIn'),
      dashboard: raw('nav.dashboard'),
      getStarted: raw('nav.getStarted'),
    },
    hero: {
      eyebrow: raw('hero.eyebrow'),
      title1: raw('hero.title1'),
      title2: raw('hero.title2'),
      title3: raw('hero.title3'),
      sub: raw('hero.sub'),
      ctaPrimary: raw('hero.ctaStartFree'),
      ctaPrimaryAuthed: raw('hero.ctaCreate'),
      ctaSecondary: raw('hero.howItWorks'),
      statLotteries: raw('hero.statLotteries'),
      statVolume: raw('hero.statVolume'),
      statPrizes: raw('hero.statPrizes'),
      badge1Title: raw('badges.tronTitle'),
      badge1Sub: raw('badges.tronSub'),
      badge2Title: raw('badges.solTitle'),
      badge2Sub: raw('badges.solSub'),
      badge3Title: raw('badges.polTitle'),
      badge3Sub: raw('badges.polSub'),
    },
    marquee: t.raw('marquee') as string[],
    how: {
      eyebrow: raw('how.tag'),
      heading: raw('how.heading'),
      intro: raw('how.intro'),
      srFlow: raw('how.srFlow'),
      hint: raw('how.hint'),
      edgeHit: raw('how.edgeHit'),
      edgeMissed: raw('how.edgeMissed'),
      nodes: {
        create: { title: raw('how.createTitle'), sub: raw('how.createSub'), desc: raw('how.createDesc'), chips: t.raw('how.createChips') as string[] },
        sell: { title: raw('how.sellTitle'), sub: raw('how.sellSub'), desc: raw('how.sellDesc'), chips: t.raw('how.sellChips') as string[] },
        close: { title: raw('how.closeTitle'), sub: raw('how.closeSub'), desc: raw('how.closeDesc'), chips: t.raw('how.closeChips') as string[] },
        seal: { title: raw('how.sealTitle'), sub: raw('how.sealSub'), desc: raw('how.sealDesc'), chips: t.raw('how.sealChips') as string[] },
        draw: { title: raw('how.drawTitle'), sub: raw('how.drawSub'), desc: raw('how.drawDesc'), chips: t.raw('how.drawChips') as string[] },
        pay: { title: raw('how.payTitle'), sub: raw('how.paySub'), desc: raw('how.payDesc'), chips: t.raw('how.payChips') as string[] },
        verify: { title: raw('how.verifyTitle'), sub: raw('how.verifySub'), desc: raw('how.verifyDesc'), chips: t.raw('how.verifyChips') as string[] },
        refund: { title: raw('how.refundTitle'), sub: raw('how.refundSub'), desc: raw('how.refundDesc'), chips: t.raw('how.refundChips') as string[] },
      },
      sealNotes: t.raw('how.sealNotes') as string[],
      drawNotes: t.raw('how.drawNotes') as string[],
    },
    features: {
      eyebrow: raw('features.tag'),
      heading: raw('features.heading'),
      cards: [
        { title: raw('features.hostTitle'), body: raw('features.hostBody') },
        { title: raw('features.fairTitle'), body: raw('features.fairBody') },
        { title: raw('features.instantTitle'), body: raw('features.instantBody') },
        { title: raw('features.walletTitle'), body: raw('features.walletBody') },
        { title: raw('features.liveTitle'), body: raw('features.liveBody') },
        { title: raw('features.proTitle'), body: raw('features.proBody') },
      ],
    },
    numbers: {
      eyebrow: raw('numbers.eyebrow'),
      creators: raw('numbers.creators'),
      tickets: raw('numbers.tickets'),
      winners: raw('numbers.winners'),
      prizes: raw('numbers.prizes'),
    },
    why: {
      eyebrow: raw('why.tag'),
      heading: raw('why.heading'),
      cards: [
        { title: raw('why.peopleTitle'), body: raw('why.peopleBody') },
        { title: raw('why.cryptoTitle'), body: raw('why.cryptoBody') },
        { title: raw('why.transparentTitle'), body: raw('why.transparentBody') },
      ],
    },
    networks: {
      eyebrow: raw('networks.eyebrow'),
      heading: raw('networks.heading'),
      intro: raw('networks.intro'),
      live: raw('networks.live'),
      soon: raw('networks.soon'),
    },
    app: {
      eyebrow: raw('download.eyebrow'),
      heading: raw('download.heading'),
      body: raw('download.body'),
      checklist: [raw('download.feat1'), raw('download.feat2'), raw('download.feat3')],
      appStoreSmall: raw('download.appStoreSmall'),
      appStoreName: raw('download.appStoreName'),
      appStoreAria: raw('download.appStoreAria'),
      googleSmall: raw('download.googleSmall'),
      googleName: raw('download.googleName'),
      googleAria: raw('download.googleAria'),
      soon: raw('download.soon'),
      note: raw('download.note'),
      chipWon: raw('download.youWon'),
    },
    cta: {
      heading: raw('cta.heading'),
      body: raw('cta.body'),
      buttonGuest: raw('cta.createGuest'),
      buttonAuthed: raw('cta.createAuthed'),
    },
    footer: {
      browse: raw('footer.browse'),
      features: raw('footer.features'),
      howItWorks: raw('footer.howItWorks'),
      stats: raw('footer.stats'),
      verify: raw('footer.verify'),
      becomeCreator: raw('footer.becomeCreator'),
      getApp: raw('footer.getApp'),
      terms: raw('footer.terms'),
      privacy: raw('footer.privacy'),
      copy: raw('footer.copy'),
    },
  }

  // Organization + WebSite structured data. Static (no DB), so it renders directly in the body
  // without a Suspense boundary — it can't stall hydration the way a DB fetch would.
  return (
    <>
      <JsonLd data={siteJsonLd()} />
      <Landing3D copy={copy} />
    </>
  )
}
