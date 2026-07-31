import LocaleSwitcher from '@/components/LocaleSwitcher'

/**
 * Header + footer for the public games pages. Games Phase 8.
 *
 * A SERVER component with no state, so the pages that use it stay client-free and may `await` in
 * their bodies (see the note at the top of `games/page.tsx`). `LocaleSwitcher` is the one client
 * component in the tree and it is deliberately below the fold of that rule: it renders inside the
 * header, holds no page data, and the pages' own awaits happen before it is ever reached.
 *
 * Every outbound link is locale-prefixed except /login and /register, which are unprefixed doorways
 * by design — matching /browse exactly.
 */
export default function GamesChrome({
  lp, current, showTournaments = false, tournamentsLabel = 'Tournaments', children,
}: {
  /** Locale prefix: '' for English, '/de' etc. otherwise. */
  lp: string
  current: 'hub' | 'game' | 'tournaments'
  /**
   * Whether to offer the Tournaments link at all. Tournaments Phase 5, and it defaults to FALSE on
   * purpose: the tournament surface is dark until an operator switches it on, and a permanent nav
   * item would announce a section that answers 404 — the same leak the 404-not-403 rule elsewhere
   * exists to prevent. Callers pass `true` only when they have confirmed, from the API with no
   * credentials, that a logged-out visitor can actually reach it.
   */
  showTournaments?: boolean
  /** Localised, because the tournaments pages are translated even though this chrome's own copy is not. */
  tournamentsLabel?: string
  children: React.ReactNode
}) {
  return (
    <div className="gx">
      <header className="gx-header">
        <div className="gx-header-in">
          <a href={`${lp}/`} className="gx-brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-green.png" alt="MY CLOVER" width={28} height={28} />
            <span>MY CLOVER</span>
          </a>
          <nav className="gx-nav">
            <a href={`${lp}/games`} className={current === 'hub' ? 'is-current' : ''}>Games</a>
            {showTournaments && (
              <a href={`${lp}/tournaments`} className={current === 'tournaments' ? 'is-current' : ''}>
                {tournamentsLabel}
              </a>
            )}
            <a href={`${lp}/browse`}>Lotteries</a>
            <a href={`${lp}/how-it-works`}>How it works</a>
            <LocaleSwitcher urlMode />
            <a href="/login" className="gx-nav-signin">Sign in</a>
            <a href="/register" className="gx-btn gx-btn-primary gx-btn-sm" data-umami-event="games-nav-register">
              Get started
            </a>
          </nav>
        </div>
      </header>

      <main className="gx-main">{children}</main>

      <footer className="gx-footer">
        <div className="gx-footer-in">
          <a href={`${lp}/`} className="gx-brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-green.png" alt="" width={24} height={24} />
            <span>MY CLOVER</span>
          </a>
          <nav>
            <a href={`${lp}/games`}>Games</a>
            {showTournaments && <a href={`${lp}/tournaments`}>{tournamentsLabel}</a>}
            <a href={`${lp}/browse`}>Browse lotteries</a>
            <a href={`${lp}/verify`}>Verify a draw</a>
            <a href={`${lp}/how-it-works`}>How it works</a>
            <a href={`${lp}/faq`}>FAQ</a>
            <a href={`${lp}/terms`}>Terms</a>
            <a href={`${lp}/privacy`}>Privacy</a>
          </nav>
        </div>
      </footer>
    </div>
  )
}
