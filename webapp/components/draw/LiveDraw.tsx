'use client'

/**
 * Live Glass Draw — drop-in for the lottery detail page. Mounts for a lottery in a draw-relevant
 * state (sealed / drawing / completed) and renders the paced provably-fair reveal. Returns null when
 * there's nothing to show (e.g. a completed draw that predates the live-show engine — no commitment,
 * no events), so old lotteries look exactly as before.
 */

import { useDrawState } from './useDrawState'
import DrawStage from './DrawStage'

export default function LiveDraw({
  lotteryId,
  symbol,
  onComplete,
  className,
}: {
  lotteryId: string
  /** the lottery's native settlement coin symbol (e.g. TRX). */
  symbol: string
  /** called once when the show completes — the host can refresh its winners card / status. */
  onComplete?: () => void
  className?: string
}) {
  const { vm, loading } = useDrawState(lotteryId, { onComplete })
  if (loading || !vm || !vm.hasShow) return null
  return (
    <div className={className}>
      <DrawStage vm={vm} symbol={symbol} lotteryId={lotteryId} />
    </div>
  )
}
