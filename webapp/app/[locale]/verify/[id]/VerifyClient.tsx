'use client'

/**
 * Public "verify this draw" page (Phase 5) — container. Fetches the verification bundle for a completed
 * draw and runs the open-source checker (lib/draw-verify) entirely in the browser, then hands the result
 * to <VerifyView>. Shareable, no login. See VerifyView.tsx for the UI.
 */

import { useCallback, useEffect, useState } from 'react'
import { verifyDraw, type VerifyBundle, type VerifyReport } from '@/lib/draw-verify'
import VerifyView, { type VerifyPhase } from './VerifyView'

export default function VerifyClient({ id }: { id: string }) {
  const [phase, setPhase] = useState<VerifyPhase>('loading')
  const [bundle, setBundle] = useState<VerifyBundle | null>(null)
  const [report, setReport] = useState<VerifyReport | null>(null)
  const [status, setStatus] = useState<string>('')

  const run = useCallback(async () => {
    setPhase('loading')
    try {
      const res = await fetch(`/api/lottery/${id}/verify`, { cache: 'no-store' })
      if (res.status === 404) return setPhase('notFound')
      if (!res.ok) return setPhase('error')
      const data = (await res.json()) as VerifyBundle
      setBundle(data)
      setStatus(data.status)
      if (!data.verifiable) return setPhase('notVerifiable')
      setReport(await verifyDraw(data))
      setPhase('done')
    } catch {
      setPhase('error')
    }
  }, [id])

  // Hide the server-rendered SEO hero once this interactive checker mounts. A class on <html> (not a
  // direct style) is used so the CSS rule in globals.css also hides the hero when <Suspense> streams
  // it in AFTER this effect runs.
  useEffect(() => {
    document.documentElement.classList.add('ssr-hydrated')
  }, [])

  useEffect(() => {
    void run()
  }, [run])

  return <VerifyView id={id} phase={phase} bundle={bundle} report={report} status={status} onRetry={run} />
}
