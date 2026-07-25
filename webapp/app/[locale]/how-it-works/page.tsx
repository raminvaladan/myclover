import type { Metadata } from 'next'
import ContentPage from '@/components/content/ContentPage'
import GamesCallout from '@/components/games/GamesCallout'
import JsonLd from '@/components/seo/JsonLd'
import { howItWorksJsonLd } from '@/lib/seo/jsonld'
import { localizedAlternates } from '@/lib/seo/hreflang'
import '@/app/legal.css'

// SEO Phase 7 — public explainer page. English long-form content (like /terms and /privacy); it lives
// under [locale] only for the canonical + 22-locale hreflang cluster, not for translation.
export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  return {
    title: 'How it works',
    description:
      'How MY CLOVER runs on-chain lotteries end to end: dedicated wallets, USD-priced tickets paid ' +
      'in native crypto, provably-fair draws anchored to a future blockchain block, instant payouts, ' +
      'and public verification anyone can re-check.',
    alternates: localizedAlternates(locale, '/how-it-works'),
  }
}

const SECTIONS: { id: string; title: string; body: React.ReactNode }[] = [
  {
    id: 'overview',
    title: 'What MY CLOVER is',
    body: (
      <p>
        MY CLOVER is a crypto-native platform where approved <strong>creators host their own
        lotteries</strong> and anyone eligible can join in seconds. We do not run the draws ourselves —
        we provide the technology and the on-chain rails. Every entry and every prize settles{' '}
        <strong>on-chain in the network’s native coin</strong> (TRX on the TRON network today), so the
        blockchain, not a private database, is the source of truth. Winners are chosen by a{' '}
        <strong>provably-fair</strong> process that anyone can independently verify.
      </p>
    ),
  },
  {
    id: 'wallet',
    title: 'Every lottery gets its own on-chain wallet',
    body: (
      <p>
        When a creator publishes a lottery, it is assigned its <strong>own dedicated blockchain
        wallet</strong>. Ticket payments flow straight into that wallet, and prizes and any refunds are
        paid out of it. Nothing is pooled with other lotteries or with the platform’s own funds, and the
        wallet’s balance and transactions are visible on the public blockchain the whole time.
      </p>
    ),
  },
  {
    id: 'tickets',
    title: 'Buying a ticket',
    body: (
      <>
        <p>
          Ticket prices are set by the creator in <strong>US dollars</strong>, so the price is stable and
          easy to understand. At the moment you buy, that USD price is converted to the network’s native
          coin at the <strong>live exchange rate</strong> and charged from your balance, and the coins move
          on-chain into the lottery’s wallet.
        </p>
        <p>
          You can buy one ticket or several. Each ticket you hold is one weighted entry in the draw —{' '}
          <strong>more tickets means a proportionally higher chance</strong> of winning, and taking part
          never guarantees a win.
        </p>
      </>
    ),
  },
  {
    id: 'closing',
    title: 'How a lottery closes',
    body: (
      <>
        <p>A lottery ends in one of two ways, chosen by the creator when they set it up:</p>
        <ul>
          <li><strong>Time-based</strong> — it closes at a fixed deadline, whatever tickets have sold by then.</li>
          <li>
            <strong>Target-based</strong> — it closes the moment its funding target is reached. If the
            deadline arrives and the target was <em>not</em> reached, the lottery is cancelled and{' '}
            <strong>every ticket is automatically refunded</strong> from its own wallet (see Refunds below).
          </li>
        </ul>
        <p>Once a lottery closes, entries are frozen — no more tickets can be bought or changed.</p>
      </>
    ),
  },
  {
    id: 'seal',
    title: 'The commitment (why nobody can cheat)',
    body: (
      <>
        <p>
          The instant entries freeze, the platform publishes a <strong>cryptographic commitment</strong>{' '}
          — a SHA-256 hash of a secret seed it has generated for this draw — and pins the draw to a{' '}
          <strong>specific future block</strong> on the blockchain (a block that has not been produced
          yet). Both the hash and the target block number are published <em>before</em> the outcome is
          known.
        </p>
        <p>
          Because the seed is committed in advance, the platform cannot change it later without the hash no
          longer matching. And because the draw depends on a future block that nobody controls, no one — not
          the creator, not the platform — can predict or steer the result.
        </p>
      </>
    ),
  },
  {
    id: 'draw',
    title: 'The draw',
    body: (
      <p>
        Once the pinned block is produced, its hash is combined with the now-<strong>revealed</strong>{' '}
        secret seed to produce the random value that selects the winner. Entries are weighted by the number
        of tickets held, so a participant with more tickets has a proportionally larger share of the
        outcome. The whole computation is deterministic: given the same public inputs, it always yields the
        same winner — which is exactly what makes it checkable.
      </p>
    ),
  },
  {
    id: 'payout',
    title: 'Prizes and fees',
    body: (
      <>
        <p>
          Prizes are paid <strong>on-chain</strong> straight to the winners’ wallets out of the lottery’s
          own wallet. The pool is split at creation into three fixed shares:
        </p>
        <ul>
          <li>the <strong>prize pool</strong> for winners (the large majority of the pool);</li>
          <li>a <strong>platform fee of up to 10%</strong>; and</li>
          <li>a <strong>creator fee of up to 10%</strong> for the person hosting the lottery.</li>
        </ul>
        <p>
          Neither fee ever exceeds 10%. Blockchain network fees (“gas”) for a transaction are paid by the
          user making it, from their own balance.
        </p>
      </>
    ),
  },
  {
    id: 'verify',
    title: 'Verify it yourself',
    body: (
      <p>
        Every completed draw has a permanent, public <strong>verification page</strong> that shows the
        committed hash, the revealed seed, the block the draw was anchored to, the full list of weighted
        entries, and the resulting winner. Anyone can re-run the exact same calculation with an{' '}
        <strong>open-source checker</strong> and confirm the result independently — you never have to trust
        us, you can check. We do not, and technically cannot, secretly choose winners.
      </p>
    ),
  },
  {
    id: 'refunds',
    title: 'Refunds',
    body: (
      <p>
        Ticket purchases are generally <strong>final</strong>. The one exception is a{' '}
        <strong>target-based</strong> lottery that does not reach its target by its deadline: it is
        cancelled automatically, and every ticket is refunded from that lottery’s own wallet, minus the
        small blockchain network fee required to send the refund. Time-based lotteries and completed draws
        are not refundable.
      </p>
    ),
  },
  {
    id: 'networks',
    title: 'Networks and coins',
    body: (
      <p>
        MY CLOVER settles in each network’s <strong>native coin</strong>. <strong>TRON (TRX)</strong> is
        live today; <strong>Solana</strong> and <strong>Polygon</strong> are on the roadmap. Because prices
        are quoted in USD and charged in the native coin at the live rate, the experience stays the same
        wherever you are, while every payment remains fully on-chain and verifiable.
      </p>
    ),
  },
]

export default function HowItWorksPage() {
  return (
    <>
      <JsonLd data={howItWorksJsonLd()} />
      <ContentPage
        current="how"
        title="How MY CLOVER"
        titleEm="works"
        lede="From publish to payout to public proof — exactly what happens when you run or join a lottery on MY CLOVER. No bank, no middleman, nothing hidden."
        toc={SECTIONS.map(({ id, title }) => ({ id, title }))}
      >
        <div className="legal-callout">
          <div className="tag">In one line</div>
          <p>
            Approved creators host lotteries that settle on-chain in native crypto. Tickets are priced in
            USD, winners are chosen by a provably-fair draw anchored to a future blockchain block, prizes
            pay out instantly, and every draw can be independently verified by anyone.
          </p>
        </div>
        {SECTIONS.map((s, i) => (
          <section key={s.id} id={s.id} className="legal-section">
            <h2>
              <span className="legal-num">{String(i + 1).padStart(2, '0')}</span>
              <span>{s.title}</span>
            </h2>
            {s.body}
          </section>
        ))}
        {/* Games Phase 9 — a client component, so this page's body still awaits nothing. */}
        <GamesCallout />
      </ContentPage>
    </>
  )
}
