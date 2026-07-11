import { getTranslations } from 'next-intl/server'
import Landing3D from '@/components/landing3d/Landing3D'
import type { Landing3DCopy } from '@/components/landing3d/copy'
import './landing3d.css'

// THE landing page — the 3D blockchain-globe design (previewed at /landing-3d,
// promoted here after approval; the old aurora landing was removed).
// Copy comes from the next-intl `landing` namespace (22 locales). t.raw() is
// used for every string so the inline <em>/<b>/<br></br> tags survive verbatim
// for renderRich() in Landing3D; none of these strings carry ICU variables.
export default async function Home() {
  const t = await getTranslations('landing')
  const raw = (key: string) => t.raw(key) as string

  const copy: Landing3DCopy = {
    srSummary: raw('srSummary'),
    nav: {
      howItWorks: raw('nav.howItWorks'),
      features: raw('nav.features'),
      stats: raw('nav.stats'),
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
      steps: [
        { title: raw('how.step1Title'), body: raw('how.step1Body') },
        { title: raw('how.step2Title'), body: raw('how.step2Body') },
        { title: raw('how.step3Title'), body: raw('how.step3Body') },
      ],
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
      features: raw('footer.features'),
      howItWorks: raw('footer.howItWorks'),
      stats: raw('footer.stats'),
      getApp: raw('footer.getApp'),
      terms: raw('footer.terms'),
      privacy: raw('footer.privacy'),
      copy: raw('footer.copy'),
    },
  }

  return <Landing3D copy={copy} />
}
