import LottieIcon from './LottieIcon'

/**
 * The one loading state for the whole app — the MY CLOVER clover.
 *
 * Used by every route segment's loading.tsx (what you see BETWEEN pages, while the next route's
 * payload streams in) and by the full-page "still fetching" states inside client pages. Same
 * animation in both places on purpose: a route transition that immediately hands off to a page's
 * own fetch would otherwise swap one spinner for a different one.
 *
 * The 120ms delay before it fades in means an instant navigation never flashes a loader.
 */
export default function PageLoader({
  size = 128,
  minHeight = '60vh',
}: {
  size?: number
  /** '100vh' for full-screen segments; the default suits a page body inside an app shell. */
  minHeight?: string
}) {
  return (
    <div className="pl-root" style={{ minHeight }} role="status" aria-label="Loading">
      <LottieIcon src="/lottie/clover_loading.json" style={{ width: size, height: size }} />
      <style>{`
        .pl-root {
          display: flex; align-items: center; justify-content: center; width: 100%;
          animation: plFade .2s ease-out .12s both;
        }
        @keyframes plFade { from { opacity: 0 } to { opacity: 1 } }
        @media (prefers-reduced-motion: reduce) { .pl-root { animation: none } }
      `}</style>
    </div>
  )
}
