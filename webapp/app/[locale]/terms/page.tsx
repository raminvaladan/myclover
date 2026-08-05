import type { Metadata } from 'next'
import LegalPage from '@/components/legal/LegalPage'
import { localizedAlternates } from '@/lib/seo/hreflang'
import '@/app/legal.css'

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  return {
    // Template in the root layout appends " | MY CLOVER".
    title: 'Terms of Service',
    description:
      'The terms that govern your use of MY CLOVER, the user-hosted, on-chain lottery platform.',
    // Self-canonical per locale + 22-locale hreflang cluster (+ x-default → en). SEO Phase 5b.
    alternates: localizedAlternates(locale, '/terms'),
  }
}

const SECTIONS: { id: string; title: string; body: React.ReactNode }[] = [
  {
    id: 'agreement',
    title: 'Agreement to these Terms',
    body: (
      <p>
        Welcome to MY CLOVER (the “Platform”, “we”, “us”, or “our”). These Terms of Service
        (the “Terms”) are a binding agreement between you and MY CLOVER. By creating an account,
        or by accessing or using the Platform in any way, you confirm that you have read,
        understood, and agree to be bound by these Terms and our{' '}
        <a href="/privacy">Privacy Policy</a>. If you do not agree, please do not use the Platform.
      </p>
    ),
  },
  {
    id: 'who-we-are',
    title: 'Who we are',
    body: (
      <p>
        MY CLOVER is built and operated by an international team of independent developers. We
        intend to register a formal company in the future; when we do, the operating entity, its
        management and team, and its registered details will be published on this page. Until then,
        you can reach the team any time at{' '}
        <a href="mailto:support@myclover.win">support@myclover.win</a>.
      </p>
    ),
  },
  {
    id: 'eligibility',
    title: 'Eligibility',
    body: (
      <>
        <p>
          You must be at least <strong>18 years old</strong> to use the Platform. We ask for your
          date of birth when you register and refuse any account that declares an age under 18, but
          that is a declaration — we do not verify it against identity documents. If we find that an
          account belongs to someone under 18 — at any stage, and regardless of activity or
          balance — we may suspend or cancel it.
        </p>
        <p>
          The Platform is available only where paid-entry lotteries are lawful.{' '}
          <strong>You are solely responsible for making sure your use is legal where you live.</strong>{' '}
          We block access from sanctioned jurisdictions and from places where online lotteries are
          prohibited, and we may restrict additional regions at our discretion.
        </p>
      </>
    ),
  },
  {
    id: 'how-it-works',
    title: 'What MY CLOVER is',
    body: (
      <p>
        MY CLOVER is a crypto-native platform where approved creators host their own lotteries.{' '}
        <strong>We do not operate the draws</strong> — we provide the technology and the on-chain
        rails. Tickets are priced in US dollars and paid in the network’s native coin (TRX on the
        TRON network today) at the live exchange rate at the moment of purchase. Winners are chosen
        by a provably-fair, on-chain process that anyone can independently verify.
      </p>
    ),
  },
  {
    id: 'accounts',
    title: 'Your account',
    body: (
      <p>
        You are responsible for your account and for keeping your login credentials secure. You
        agree to provide accurate information, keep it up to date, use only one account, and not
        share your account with anyone. You are responsible for all activity that happens under your
        account.
      </p>
    ),
  },
  {
    id: 'creators',
    title: 'Hosting as a creator',
    body: (
      <p>
        Hosting lotteries is available only to approved creators — see{' '}
        <a href="/become-creator">how to become a creator</a>. As a creator,{' '}
        <strong>you are solely responsible for the lotteries you host</strong>, including their
        legality, accuracy, prizes, and compliance with these Terms and all applicable laws. You
        must not host lotteries that are illegal, fraudulent, misleading, or that infringe anyone’s
        rights. We may review, refuse, edit, remove, or suspend any lottery or creator account at
        our discretion.
      </p>
    ),
  },
  {
    id: 'tickets-draws',
    title: 'Tickets, draws & prizes',
    body: (
      <p>
        When you buy a ticket, the native coin is transferred on-chain into that lottery’s own
        dedicated wallet. Entries become final once the draw is sealed. Winners are selected by a
        verifiable, blockchain-anchored draw, and <strong>taking part never guarantees a win</strong>.
        Prizes are paid on-chain to winners’ wallets. You are responsible for the wallet linked to
        your account and for blockchain conditions that are outside our control.
      </p>
    ),
  },
  {
    id: 'fees',
    title: 'Fees',
    body: (
      <p>
        MY CLOVER charges a <strong>platform fee of up to 10%</strong> of each lottery’s pool, and
        the hosting creator may earn a <strong>creator fee of up to 10%</strong>. The rest of the
        pool funds the prizes. We currently apply 10% to the platform and 10% to the creator; these
        rates may change as our financial policy evolves, but{' '}
        <strong>neither the platform fee nor the creator fee will ever exceed 10%</strong>.
        Blockchain network fees (“gas”) are paid by the transacting user from their own balance.
      </p>
    ),
  },
  {
    id: 'refunds',
    title: 'Refunds',
    body: (
      <p>
        Ticket purchases are generally <strong>final and non-refundable</strong>. There is one
        exception: if a <strong>target-based</strong> lottery does not reach its target by its
        deadline, every ticket is <strong>automatically refunded</strong> from that lottery’s own
        wallet, minus the blockchain network fee needed to send the refund. Time-based lotteries and
        completed draws are not refundable.
      </p>
    ),
  },
  {
    id: 'crypto-risk',
    title: 'Crypto, wallets & custody',
    body: (
      <>
        <p>
          The Platform uses internal custodial wallets: <strong>we hold the encrypted keys</strong>{' '}
          to the wallets created for your account and for each lottery. By using the Platform you
          acknowledge and accept that:
        </p>
        <ul>
          <li>blockchain transactions are <strong>irreversible</strong> and cannot be reversed by us or anyone;</li>
          <li>crypto assets are <strong>volatile</strong> and their value can change sharply and quickly;</li>
          <li>prices shown in US dollars are converted to the native coin at a live third-party rate, which may move between the time you are quoted and the time a transaction settles;</li>
          <li>funds held on the Platform are <strong>not bank deposits, are not insured, and carry no guarantee</strong>; and</li>
          <li>you are responsible for your own wallet details and for losses caused by your own mistakes.</li>
        </ul>
        <p>Only use the Platform with amounts you can afford to lose.</p>
      </>
    ),
  },
  {
    id: 'taxes',
    title: 'Taxes',
    body: (
      <p>
        You are solely responsible for determining, reporting, and paying any taxes that apply to
        your use of the Platform, including on any winnings. We do not withhold taxes on your behalf
        and we are not your tax advisor.
      </p>
    ),
  },
  {
    id: 'prohibited',
    title: 'Prohibited conduct',
    body: (
      <>
        <p>You agree that you will not:</p>
        <ul>
          <li>use the Platform if you are under 18 or where it is illegal for you;</li>
          <li>launder money or fund any illegal activity;</li>
          <li>commit fraud or deceive other users;</li>
          <li>create multiple, fake, or impersonating accounts;</li>
          <li>use bots, scripts, or automation to gain an unfair advantage;</li>
          <li>attempt to manipulate, exploit, reverse-engineer, or interfere with draws, wallets, or the Platform; or</li>
          <li>break any law that applies to you.</li>
        </ul>
        <p>We may report unlawful activity to the relevant authorities.</p>
      </>
    ),
  },
  {
    id: 'suspension',
    title: 'Suspension & termination',
    body: (
      <p>
        We may suspend, restrict, or terminate any account or lottery, and remove any content, at
        any time and at our discretion — including where we suspect fraud, illegal use, or a breach
        of these Terms, or where we need to protect users or the Platform. Where we hold funds tied
        to a lawful lottery, we will handle them in line with that lottery’s rules and these Terms.
      </p>
    ),
  },
  {
    id: 'fairness',
    title: 'Provably-fair draws',
    body: (
      <p>
        Draws use a commit-reveal process seeded by a future public blockchain block, and every
        completed draw can be independently re-checked on its public verification page. We do not —
        and technically cannot — secretly choose winners. We do not, however, warrant that a creator
        entered a given lottery’s inputs honestly beyond what the public on-chain record shows.
      </p>
    ),
  },
  {
    id: 'disclaimers',
    title: 'Disclaimers',
    body: (
      <p>
        The Platform is provided on an <strong>“as is” and “as available”</strong> basis, without
        warranties of any kind, whether express or implied. We do not guarantee winnings,
        uninterrupted or error-free operation, the value or availability of any crypto asset, or the
        conduct of creators or other users. Nothing on the Platform is financial, legal, or tax
        advice.
      </p>
    ),
  },
  {
    id: 'liability',
    title: 'Limitation of liability',
    body: (
      <p>
        To the maximum extent permitted by law, MY CLOVER and its team will not be liable for any
        indirect, incidental, special, or consequential damages, or for any lost funds, profits, or
        opportunities, arising from your use of the Platform, from crypto volatility or irreversible
        transactions, or from the acts of creators or third parties. Where liability cannot be
        excluded, it is limited to the fees you paid us in the three months before the event giving
        rise to the claim.
      </p>
    ),
  },
  {
    id: 'indemnity',
    title: 'Indemnification',
    body: (
      <p>
        You agree to indemnify and hold harmless MY CLOVER and its team from any claims, losses,
        liabilities, and expenses (including reasonable legal fees) arising out of your use of the
        Platform, the lotteries you host, your breach of these Terms, or your violation of any law
        or third-party right.
      </p>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to the Platform and Terms',
    body: (
      <p>
        We may update the Platform and these Terms from time to time. When we make material changes,
        we will update the “last updated” date at the top of this page. By continuing to use the
        Platform after changes take effect, you accept the updated Terms.
      </p>
    ),
  },
  {
    id: 'law',
    title: 'Governing law & disputes',
    body: (
      <p>
        Until we register a formal operating company, these Terms are not tied to the law of any
        single country, and we aim to resolve any issue directly and in good faith — please contact
        our team or support first. Once an operating company is registered, these Terms will be
        governed by the laws of that company’s home jurisdiction, and this section will be updated
        accordingly. Nothing here removes any mandatory rights you have under the laws of your own
        country.
      </p>
    ),
  },
  {
    id: 'contact',
    title: 'Contact',
    body: (
      <p>
        Have a question about these Terms? Email us at{' '}
        <a href="mailto:support@myclover.win">support@myclover.win</a> or{' '}
        <a href="mailto:info@myclover.win">info@myclover.win</a>.
      </p>
    ),
  },
]

export default function TermsPage() {
  return (
    <LegalPage
      kind="terms"
      title="Terms of"
      titleEm="Service"
      lede="The agreement between you and MY CLOVER — please read it before you host or join a lottery."
      updated="August 5, 2026"
      toc={SECTIONS.map(({ id, title }) => ({ id, title }))}
    >
      <div className="legal-callout">
        <div className="tag">Quick summary</div>
        <p>
          You must be <strong>18+</strong>. Approved creators host on-chain lotteries; anyone
          eligible can join. Crypto and lotteries carry real risk, prizes are never guaranteed, and
          most ticket purchases are final. This summary is not the contract — the sections below
          are — and this is a starting version, not legal advice.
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
    </LegalPage>
  )
}
