// Landing 3D — copy dictionary.
// i18n-ready: every string the page renders lives here and is passed into the
// components as props. Rich text uses next-intl-style inline tags (<em>, <b>)
// rendered by renderRich() in Landing3D.tsx, so this dictionary can later be
// swapped 1:1 for a next-intl namespace without touching the components.

export interface Landing3DCopy {
  srSummary: string
  nav: {
    howItWorks: string
    features: string
    stats: string
    signIn: string
    getStarted: string
  }
  hero: {
    eyebrow: string
    title1: string
    title2: string
    title3: string
    sub: string // supports <b>
    ctaPrimary: string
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
    heading: string // supports <em>
    intro: string
    steps: { title: string; body: string }[]
  }
  features: {
    eyebrow: string
    heading: string // supports <em>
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
  app: {
    eyebrow: string
    heading: string // supports <em>
    body: string
    checklist: string[]
    appStoreSmall: string
    appStoreName: string
    googleSmall: string
    googleName: string
    soon: string
    note: string
    chipWon: string
  }
  cta: {
    heading: string // supports <em>
    body: string
    button: string
  }
  footer: {
    features: string
    howItWorks: string
    stats: string
    getApp: string
    terms: string
    privacy: string
    copy: string
  }
}

export const landing3DCopyEn: Landing3DCopy = {
  srSummary:
    'MY CLOVER is the first user-hosted, crypto-native lottery platform. You host the lottery — not us. Launch your own on-chain lottery in minutes with a dedicated on-chain wallet; deposits and prizes settle instantly on the TRON blockchain in TRX. The decorative background shows an animated globe of glowing points linked by a blockchain of blocks and transaction arcs.',
  nav: {
    howItWorks: 'How It Works',
    features: 'Features',
    stats: 'Stats',
    signIn: 'Sign In',
    getStarted: 'Get Started',
  },
  hero: {
    eyebrow: 'The first user-hosted crypto lottery',
    title1: 'Host',
    title2: 'Lotteries.',
    title3: 'Build Fortune.',
    sub: 'MY CLOVER is the first platform where <b>you</b> host the lottery — not us. Launch your own crypto lottery in minutes, give it a dedicated on-chain wallet, and let anyone join in seconds. Deposits and prizes settle <b>instantly</b> on the blockchain — no bank, no middleman, just verifiable transparency.',
    ctaPrimary: 'Start for Free',
    ctaSecondary: 'How it works',
    statLotteries: 'Lotteries Launched',
    statVolume: 'On-Chain Volume',
    statPrizes: 'Prizes Paid',
    badge1Title: 'Instant Payouts',
    badge1Sub: 'On-chain · Paid in seconds',
    badge2Title: 'Built on TRON',
    badge2Sub: 'Every draw on-chain',
    badge3Title: "You're the Host",
    badge3Sub: 'No bank needed',
  },
  marquee: [
    'User-Hosted',
    'Crypto-Native',
    'Instant Payouts',
    'Dedicated Wallet',
    'Fully On-Chain',
    'Native Coin',
    'No Bank Needed',
    'Provably Fair',
    'Transparent by Design',
    'Earn Anywhere',
  ],
  how: {
    eyebrow: 'How It Works',
    heading: 'Three steps to your <em>own lottery</em>',
    intro:
      'No code. No bank. No middleman. Launch a lottery in minutes, share your link, and let the blockchain handle the rest — fairly, transparently, and instantly.',
    steps: [
      {
        title: 'Create Your Lottery',
        body: 'Set your ticket price, prizes, and draw time. The moment you publish, your lottery gets its own dedicated on-chain wallet.',
      },
      {
        title: 'Share & Sell Tickets',
        body: 'Drop your link anywhere. Anyone can join in seconds, settled on-chain. Watch entries and the prize pool climb in real time.',
      },
      {
        title: 'Draw & Pay Instantly',
        body: 'At draw time a verifiable on-chain algorithm picks the winners — and pays them on-chain the same second. No delays, no disputes, no bank.',
      },
    ],
  },
  features: {
    eyebrow: 'Platform Features',
    heading: 'Everything you need to run a lottery of <em>your own</em>',
    cards: [
      {
        title: 'You Host, We Secure',
        body: 'The first platform that hands the lottery to its people. You create it, you run it, you earn from it — we just keep the blockchain rails fair and safe.',
      },
      {
        title: 'Provably Fair Draws',
        body: 'Every winner is chosen by cryptographic randomness anchored to the blockchain. Zero manipulation — auditable by anyone, forever.',
      },
      {
        title: 'Instant Payouts, In & Out',
        body: "Deposits and prize payouts settle directly on-chain in the chain's native coin, in seconds. No banks, no conversions, no waiting around.",
      },
      {
        title: 'Dedicated On-Chain Wallet',
        body: "Every lottery gets its own on-chain wallet the instant it's created. Funds stay isolated, traceable, and fully on-chain — never pooled, never hidden.",
      },
      {
        title: 'Live & Transparent',
        body: 'Tickets, participants, and prize pools update in real time and are tokenized on-chain. Anyone can verify every number, any time.',
      },
      {
        title: 'Free to Start, Pro to Scale',
        body: 'Host up to 5 lotteries a month for free. Go Pro and run unlimited — no bank account ever required.',
      },
    ],
  },
  numbers: {
    eyebrow: 'Real numbers — live from the blockchain',
    creators: 'Creators',
    tickets: 'Tickets Sold',
    winners: 'Winners Paid',
    prizes: 'Paid in Prizes',
  },
  why: {
    eyebrow: 'Why MY CLOVER',
    heading: 'A <em>first</em> of its kind',
    cards: [
      {
        title: 'The people host — not us',
        body: 'MY CLOVER is the first platform where the community runs the lotteries. You launch them, you set the rules, you keep the rewards. We never operate a single draw — we just secure the rails.',
      },
      {
        title: 'Crypto-native, bank-free',
        body: "The first lottery platform built entirely on crypto. Every deposit and payout settles instantly on-chain in the network's native coin. No bank account, no borders — anyone, anywhere can earn.",
      },
      {
        title: 'Transparent by default',
        body: "Tickets, prize pools, and payouts are fully tokenized and verifiable on-chain. Nothing is pooled in the dark. Transparency isn't a promise here — it's written into every transaction.",
      },
    ],
  },
  app: {
    eyebrow: 'Mobile App · Coming Soon',
    heading: 'Carry your luck <em>in your pocket</em>',
    body: 'The full MY CLOVER experience — host lotteries, buy tickets, and get paid on-chain — on iPhone and Android. Instant on-chain payouts, real-time draws and your own dedicated wallet, wherever you go.',
    checklist: ['Instant Payouts, in & out', 'Real-time draws & alerts', 'Your wallet, fully on-chain'],
    appStoreSmall: 'Download on the',
    appStoreName: 'App Store',
    googleSmall: 'Get it on',
    googleName: 'Google Play',
    soon: 'Soon',
    note: 'iOS & Android · launching soon — download links land right here.',
    chipWon: 'You won!',
  },
  cta: {
    heading: 'Be one of the <em>first</em> to host your own lottery',
    body: 'MY CLOVER puts the lottery in your hands — fully on-chain, fully yours. Start free; no bank account and no blockchain expertise required.',
    button: 'Create Your First Lottery',
  },
  footer: {
    features: 'Features',
    howItWorks: 'How It Works',
    stats: 'Stats',
    getApp: 'Get the App',
    terms: 'Terms',
    privacy: 'Privacy',
    copy: '© 2026 MY CLOVER · myclover.win',
  },
}
