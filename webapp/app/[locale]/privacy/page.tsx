import type { Metadata } from 'next'
import LegalPage from '@/components/legal/LegalPage'
import { localizedAlternates } from '@/lib/seo/hreflang'
import '@/app/legal.css'

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params
  return {
    // Template in the root layout appends " | MY CLOVER".
    title: 'Privacy Policy',
    description:
      'What data MY CLOVER collects, how we use it, and your choices — in plain language.',
    // Self-canonical per locale + 22-locale hreflang cluster (+ x-default → en). SEO Phase 5b.
    alternates: localizedAlternates(locale, '/privacy'),
  }
}

const SECTIONS: { id: string; title: string; body: React.ReactNode }[] = [
  {
    id: 'intro',
    title: 'About this policy',
    body: (
      <p>
        This Privacy Policy explains what personal data MY CLOVER (“we”, “us”) collects, how we use
        it, who we share it with, and the choices you have. It applies to the MY CLOVER website and
        app. We keep it short and plain on purpose.
      </p>
    ),
  },
  {
    id: 'who',
    title: 'Who we are',
    body: (
      <p>
        MY CLOVER is run by an international team of independent developers; a formal company will be
        registered later, and its details will be published here. For any privacy question, contact{' '}
        <a href="mailto:support@myclover.win">support@myclover.win</a>.
      </p>
    ),
  },
  {
    id: 'data-we-collect',
    title: 'Data we collect',
    body: (
      <>
        <p>We collect only what we need to run the Platform:</p>
        <ul>
          <li><strong>Account data</strong> — your email address and login credentials (handled by our authentication provider), plus the country and date of birth you give at registration. The date of birth is used to enforce our 18+ rule and is never shown on your public profile.</li>
          <li><strong>Profile data</strong> — the display name, bio, and avatar you choose to add.</li>
          <li><strong>Wallet and activity data</strong> — the blockchain wallet addresses linked to your account and lotteries, and your lottery, ticket, and transaction activity.</li>
          <li><strong>Technical data</strong> — your IP address and basic device or browser information, used to operate and secure the service.</li>
        </ul>
        <p>
          We do <strong>not</strong> run advertising or third-party analytics trackers, and we do
          not build advertising profiles about you.
        </p>
      </>
    ),
  },
  {
    id: 'how-we-use',
    title: 'How we use your data',
    body: (
      <p>
        We use your data to: create and secure your account; host lotteries, sell tickets, run
        draws, and pay out prizes; prevent fraud, abuse, and underage or illegal use; provide
        support; meet legal obligations; and operate and improve the Platform.
      </p>
    ),
  },
  {
    id: 'on-chain',
    title: 'On-chain data is public and permanent',
    body: (
      <p>
        MY CLOVER settles on public blockchains (TRON today). Deposits, ticket purchases, prizes,
        and fees are recorded on the public ledger as transactions.{' '}
        <strong>This on-chain data is public by design and cannot be edited or deleted</strong> by
        us or anyone — including after you delete your account. Please do not treat wallet addresses
        or on-chain activity as private.
      </p>
    ),
  },
  {
    id: 'processors',
    title: 'Service providers we use',
    body: (
      <>
        <p>We share the minimum data needed with trusted providers who process it on our behalf:</p>
        <ul>
          <li><strong>Supabase</strong> — database, authentication, and file storage.</li>
          <li><strong>The TRON network</strong> — public blockchain settlement of on-chain transactions.</li>
          <li><strong>CoinGecko</strong> — live price rates (no personal data is sent).</li>
          <li><strong>Email and hosting providers</strong> — to deliver messages and run the service.</li>
        </ul>
        <p>We do <strong>not</strong> sell your data, and we do not share it for advertising.</p>
      </>
    ),
  },
  {
    id: 'cookies',
    title: 'Cookies',
    body: (
      <p>
        We use only essential cookies: one to keep you signed in, and one to remember your language
        preference. We do not use advertising or tracking cookies.
      </p>
    ),
  },
  {
    id: 'retention',
    title: 'Data retention & deletion',
    body: (
      <p>
        We keep your data for as long as your account is active. You can ask us to delete your
        account and personal data at any time by emailing{' '}
        <a href="mailto:support@myclover.win">support@myclover.win</a>; we will delete or anonymize
        it within <strong>30 days</strong>, except where we must keep certain records to meet legal
        obligations or resolve disputes. As noted above, on-chain transaction data is public and
        permanent and cannot be deleted.
      </p>
    ),
  },
  {
    id: 'security',
    title: 'Security',
    body: (
      <p>
        We protect your data with encryption and access controls, and wallet keys are stored
        encrypted. No system is perfectly secure, so we cannot guarantee absolute security — please
        keep your own login credentials safe.
      </p>
    ),
  },
  {
    id: 'children',
    title: 'Children',
    body: (
      <p>
        The Platform is for adults aged 18 and over only. We do not knowingly collect data from
        anyone under 18. If we learn that we have, we will delete it and close the account.
      </p>
    ),
  },
  {
    id: 'rights',
    title: 'Your rights',
    body: (
      <p>
        Depending on where you live, you may have rights to access, correct, delete, or export your
        personal data, and to object to certain processing. To exercise any of these, contact us at{' '}
        <a href="mailto:support@myclover.win">support@myclover.win</a>.
      </p>
    ),
  },
  {
    id: 'international',
    title: 'International processing',
    body: (
      <p>
        Our team and our service providers operate across different countries, so your data may be
        processed outside the country where you live. We take reasonable steps to protect it wherever
        it is handled.
      </p>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to this policy',
    body: (
      <p>
        We may update this policy from time to time. When we do, we will change the “last updated”
        date at the top of this page; continuing to use the Platform means you accept the update.
      </p>
    ),
  },
  {
    id: 'contact',
    title: 'Contact',
    body: (
      <p>
        Have a privacy question? Email us at{' '}
        <a href="mailto:support@myclover.win">support@myclover.win</a> or{' '}
        <a href="mailto:info@myclover.win">info@myclover.win</a>.
      </p>
    ),
  },
]

export default function PrivacyPage() {
  return (
    <LegalPage
      kind="privacy"
      title="Privacy"
      titleEm="Policy"
      lede="What we collect, why, and the choices you have. We collect only what we need, and we never sell your data."
      updated="August 5, 2026"
      toc={SECTIONS.map(({ id, title }) => ({ id, title }))}
    >
      <div className="legal-callout">
        <div className="tag">Quick summary</div>
        <p>
          We collect only what we need to run your account and the lotteries. We{' '}
          <strong>don’t sell your data</strong> and we run <strong>no advertising trackers</strong>.
          Your blockchain transactions are public and permanent by nature. You can ask us to delete
          your account data any time.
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
