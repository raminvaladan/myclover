import type { Metadata } from 'next'
import ContentPage from '@/components/content/ContentPage'
import GamesCallout from '@/components/games/GamesCallout'
import JsonLd from '@/components/seo/JsonLd'
import { faqJsonLd } from '@/lib/seo/jsonld'
import { localizedAlternates } from '@/lib/seo/hreflang'
import '@/app/legal.css'

// SEO Phase 7 — public FAQ. English long-form content (like /terms); lives under [locale] only for the
// canonical + hreflang cluster. The FAQPage JSON-LD's answer text is byte-identical to what renders on
// the page (plain strings, no inline HTML) because Google requires FAQ structured data to match the
// visible content — so keep answers as plain text and never diverge the two.
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  return {
    title: 'FAQ',
    description:
      'Answers to common questions about MY CLOVER: how on-chain lotteries work, how winners are chosen ' +
      'and verified, fees and refunds, wallets and withdrawals, and how to host your own.',
    alternates: localizedAlternates(locale, '/faq'),
  }
}

const FAQ_GROUPS: { id: string; title: string; items: { q: string; a: string }[] }[] = [
  {
    id: 'basics',
    title: 'Getting started',
    items: [
      {
        q: 'What is MY CLOVER?',
        a: 'MY CLOVER is a crypto-native platform where approved creators host their own on-chain lotteries and anyone eligible can join. Tickets are priced in US dollars and paid in the network’s native coin, and every draw is provably fair and publicly verifiable.',
      },
      {
        q: 'Is it free to join?',
        a: 'Creating an account and browsing lotteries is free. You only pay when you buy a ticket, at the price the creator set — quoted in US dollars and charged in the native coin at the live exchange rate.',
      },
      {
        q: 'Do I need my own crypto wallet?',
        a: 'No. MY CLOVER manages secure wallets for you, so you can top up, play, and withdraw without running your own wallet software. Funds always settle on-chain and can be withdrawn to an external address.',
      },
      {
        q: 'Which blockchains and coins are supported?',
        a: 'TRON is live today, and lotteries settle in its native coin, TRX. Solana and Polygon are on the roadmap. Prices are always quoted in US dollars and charged in the native coin at the live exchange rate at the moment of purchase.',
      },
    ],
  },
  {
    id: 'playing',
    title: 'Playing and winning',
    items: [
      {
        q: 'How do I enter a lottery?',
        a: 'Open any lottery, choose how many tickets you want, and confirm. The coins move on-chain into that lottery’s dedicated wallet, and each ticket becomes one weighted entry in the draw.',
      },
      {
        q: 'How are winners chosen?',
        a: 'When a lottery closes, the platform combines a secret seed it committed to in advance with the hash of a future blockchain block to pick the winner. Entries are weighted by the number of tickets held.',
      },
      {
        q: 'Does buying more tickets improve my odds?',
        a: 'Yes. Each ticket is one weighted entry, so holding more tickets gives you a proportionally higher chance of winning. Taking part never guarantees a win.',
      },
      {
        q: 'When and how are prizes paid?',
        a: 'Prizes are paid automatically on-chain, straight to the winner’s wallet, out of the lottery’s own dedicated wallet as soon as the draw completes.',
      },
    ],
  },
  {
    id: 'fairness',
    title: 'Fairness and verification',
    items: [
      {
        q: 'What does “provably fair” mean?',
        a: 'Before a draw, the platform publishes a cryptographic commitment — a hash of a secret seed — and pins the draw to a specific future blockchain block. Because both are fixed in advance and the block is outside anyone’s control, the result cannot be predicted or manipulated.',
      },
      {
        q: 'Can the platform or a creator rig a draw?',
        a: 'No. The winning value comes from a future block that nobody controls, combined with a seed committed in advance, so neither the platform nor the creator can choose or steer the outcome.',
      },
      {
        q: 'How can I verify a draw myself?',
        a: 'Every completed draw has a public verification page showing the committed hash, the revealed seed, the anchor block, and all weighted entries. You can re-run the same calculation with an open-source checker and confirm the winner independently.',
      },
    ],
  },
  {
    id: 'money',
    title: 'Money, fees and refunds',
    items: [
      {
        q: 'What fees does MY CLOVER charge?',
        a: 'The platform fee is up to 10% of a lottery’s pool, and the hosting creator may earn a creator fee of up to 10%. Neither ever exceeds 10%, and the rest of the pool funds the prizes. Blockchain network fees (“gas”) are paid by the user making a transaction.',
      },
      {
        q: 'Can I get a refund on a ticket?',
        a: 'Ticket purchases are generally final. The exception is a target-based lottery that does not reach its target by its deadline: it is cancelled and every ticket is automatically refunded from its own wallet, minus the network fee needed to send the refund.',
      },
      {
        q: 'Is my money safe?',
        a: 'Funds settle on-chain and each lottery has its own wallet, kept separate from platform funds. That said, crypto is volatile, blockchain transactions are irreversible, and funds held on the platform are not bank deposits and are not insured. Only play with what you can afford to lose.',
      },
      {
        q: 'How do I withdraw my balance?',
        a: 'You can withdraw your available balance on-chain to an external wallet address from your account at any time. A small blockchain network fee applies to the withdrawal transaction.',
      },
    ],
  },
  {
    id: 'hosting',
    title: 'Hosting and eligibility',
    items: [
      {
        q: 'Can I host my own lottery?',
        a: 'Hosting is open to approved creators. You can apply to become a creator, and established creators can also invite others. Once approved, you can publish lotteries and earn a creator fee as tickets sell.',
      },
      {
        q: 'Is MY CLOVER gambling, and is it legal?',
        a: 'Paid-entry lotteries are regulated differently around the world. You must be at least 18 years old, and you are responsible for making sure your use is legal where you live. The platform blocks access from prohibited and sanctioned regions.',
      },
    ],
  },
]

const ALL_QA = FAQ_GROUPS.flatMap((g) => g.items)

export default function FaqPage() {
  return (
    <>
      <JsonLd data={faqJsonLd(ALL_QA)} />
      <ContentPage
        current="faq"
        title="Frequently asked"
        titleEm="questions"
        lede="Everything you need to know about playing, winning, verifying, and hosting on MY CLOVER — in plain language."
        toc={FAQ_GROUPS.map(({ id, title }) => ({ id, title }))}
      >
        <div className="legal-callout">
          <div className="tag">Still stuck?</div>
          <p>
            Can’t find your answer? Read <strong>How it works</strong> for the full walkthrough, or email
            our team at <a href="mailto:support@myclover.win">support@myclover.win</a> — a real person will
            get back to you.
          </p>
        </div>
        {FAQ_GROUPS.map((g, i) => (
          <section key={g.id} id={g.id} className="legal-section">
            <h2>
              <span className="legal-num">{String(i + 1).padStart(2, '0')}</span>
              <span>{g.title}</span>
            </h2>
            {g.items.map((it) => (
              <div key={it.q} className="faq-item">
                <h3 className="faq-q">{it.q}</h3>
                <p>{it.a}</p>
              </div>
            ))}
          </section>
        ))}
        {/* Games Phase 9 — a client component, so this page's body still awaits nothing. */}
        <GamesCallout />
      </ContentPage>
    </>
  )
}
