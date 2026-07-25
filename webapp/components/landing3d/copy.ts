// Landing 3D — copy contract.
// i18n: every string the landing renders is passed in as props. The server page
// (app/page.tsx) builds this object from the next-intl `landing` namespace
// (22 locales; messages/en.json is the source of truth). Rich text uses
// next-intl-style inline tags (<em>, <b>, <br></br>) rendered by renderRich()
// in Landing3D.tsx.

export interface Landing3DCopy {
  srSummary: string
  nav: {
    howItWorks: string
    features: string
    stats: string
    browse: string
    /** Games Phase 9. Rendered only when the API says the section is visible to this viewer. */
    games: string
    signIn: string
    dashboard: string
    getStarted: string
  }
  hero: {
    eyebrow: string
    title1: string
    title2: string
    title3: string
    sub: string // supports <b>
    ctaPrimary: string // guest: "Start for Free"
    ctaPrimaryAuthed: string // signed-in: "Create a Lottery"
    ctaSecondary: string
    statLotteries: string
    statVolume: string
    statPrizes: string
    badge1Title: string
    badge1Sub: string
    badge2Title: string
    badge2Sub: string
    badge3Title: string
    badge3Sub: string
  }
  marquee: string[]
  how: {
    eyebrow: string
    heading: string // supports <em>/<br>
    intro: string
    srFlow: string // screen-reader walkthrough of the whole flow graph
    hint: string // "drag to explore" affordance when the spine overflows
    edgeHit: string // label on the Close→Seal edge (true branch)
    edgeMissed: string // label on the Close→Auto-refund edge (false branch)
    nodes: Record<
      'create' | 'sell' | 'close' | 'seal' | 'draw' | 'pay' | 'verify' | 'refund',
      { title: string; sub: string; desc: string; chips: string[] }
    >
    sealNotes: string[] // dashed crypto sub-node under Seal
    drawNotes: string[] // dashed crypto sub-node under Draw
  }
  features: {
    eyebrow: string
    heading: string // supports <em>/<br>
    cards: { title: string; body: string }[]
  }
  numbers: {
    eyebrow: string
    creators: string
    tickets: string
    winners: string
    prizes: string
  }
  why: {
    eyebrow: string
    heading: string // supports <em>
    cards: { title: string; body: string }[]
  }
  networks: {
    eyebrow: string
    heading: string // supports <em>
    intro: string
    live: string
    soon: string
  }
  app: {
    eyebrow: string
    heading: string // supports <em>/<br>
    body: string
    checklist: string[]
    appStoreSmall: string
    appStoreName: string
    appStoreAria: string
    googleSmall: string
    googleName: string
    googleAria: string
    soon: string
    note: string
    chipWon: string
  }
  cta: {
    heading: string // supports <em>/<br>
    body: string
    buttonGuest: string
    buttonAuthed: string
  }
  footer: {
    browse: string
    features: string
    howItWorks: string
    stats: string
    verify: string
    becomeCreator: string
    getApp: string
    terms: string
    privacy: string
    copy: string
  }
}
