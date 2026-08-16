'use client'

import { useState, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import type { GateResult } from '@/lib/admin/registry'

/**
 * MY CLOVER admin — running a capability-gated Server Action, once.
 *
 * ── The thing this exists to stop being re-derived (marketplace AD1) ─────────────────────────────
 * A gated action has **three** outcomes, not two, and the third is the one a hand-written copy
 * forgets:
 *
 *   `{ ok:false }`               → refused. Show the error.
 *   `{ ok:true, pending:true }`  → **NOT DONE.** The caller holds the capability at `approval`
 *                                  level, so the payload was queued in `admin_action_requests` for
 *                                  a senior admin. Nothing has happened yet.
 *   `{ ok:true }`                → actually executed.
 *
 * Treat `ok:true` as success and an approval-level admin is told their ban/refund/payout went
 * through when it is sitting in a queue. They move on. The failure is silent, it is on the money and
 * moderation paths, and the only tell is the action never taking effect. Every call site had to
 * remember `if (r.pending)` — so it lives here instead, and `pending` is reported as its own state
 * rather than as a flavour of success.
 *
 * `router.refresh()` fires only on a REAL execution: refreshing after a queued request would redraw
 * the same unchanged rows and read as "it didn't work".
 *
 * @example
 *   const { run, busy, err, ok } = useGatedAction()
 *   <button disabled={busy === 'ban'} onClick={() => run('ban', () => banUser(id))}>Ban</button>
 *   {err && <p className="adm-err">{err}</p>}
 *   {ok && <p className="adm-ok">{ok}</p>}
 */
export function useGatedAction(options?: {
  /** Message for a queued (approval-level) action. */
  pendingMessage?: string
  /** Message on a real execution. `null` shows nothing — for flows that close a modal instead. */
  successMessage?: string | null
  /** Skip `router.refresh()` on success (e.g. the caller navigates away itself). */
  noRefresh?: boolean
}) {
  const {
    pendingMessage = 'Submitted for approval — a senior admin will review it.',
    successMessage = null,
    noRefresh = false,
  } = options || {}

  const router = useRouter()
  /** The `key` of the action in flight — lets one hook drive a row of buttons, disabling only the
   *  one that was pressed rather than freezing the whole panel. */
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const reset = useCallback(() => { setErr(null); setOk(null) }, [])

  const run = useCallback(async (
    key: string,
    action: () => Promise<GateResult>,
    hooks?: {
      /** Ran on BOTH a real execution and a queued request — the action left the UI either way,
       *  so a modal should close in both cases. */
      onSettled?: () => void
      /** Ran only on a real execution. */
      onExecuted?: (result: Extract<GateResult, { ok: true }>) => void
    },
  ): Promise<GateResult | null> => {
    setBusy(key); setErr(null); setOk(null)
    try {
      const r = await action()
      if (!r.ok) { setErr(r.error); return r }

      hooks?.onSettled?.()
      if (r.pending) { setOk(pendingMessage); return r }

      hooks?.onExecuted?.(r)
      if (successMessage) setOk(successMessage)
      if (!noRefresh) router.refresh()
      return r
    } catch (e) {
      // A Server Action that throws (a network drop mid-request) is an UNKNOWN outcome, not a
      // failure: it may well have run. Say so rather than inviting a retry that double-applies it.
      setErr(e instanceof Error ? e.message : 'The request did not complete — reload before retrying.')
      return null
    } finally {
      setBusy(null)
    }
  }, [pendingMessage, successMessage, noRefresh, router])

  return { run, busy, err, ok, reset, setErr }
}
