'use client'

import { useEffect, type ReactNode } from 'react'

/**
 * Themed confirmation modal (MY CLOVER) — replaces native window.confirm.
 * Backdrop blur, ivory card, forest-green confirm button, gold accent.
 */
export default function ConfirmDialog({
  open, title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel',
  loading = false, confirmDisabled = false, icon, onConfirm, onCancel,
}: {
  open: boolean
  title: string
  message?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  loading?: boolean
  /** Block the confirm action without the "Processing…" spinner — e.g. while a price quote loads. */
  confirmDisabled?: boolean
  icon?: ReactNode
  onConfirm: () => void
  onCancel: () => void
}) {
  const confirmBlocked = loading || confirmDisabled
  // close on Escape
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !loading) onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, loading, onCancel])

  if (!open) return null

  return (
    <div
      onClick={() => { if (!loading) onCancel() }}
      style={{
        position: 'fixed', inset: 0, zIndex: 1000,
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        background: 'rgba(26,24,20,0.45)', backdropFilter: 'blur(4px)',
        animation: 'cd-fade 0.15s ease-out',
      }}>
      <div
        onClick={e => e.stopPropagation()}
        className="rounded-2xl w-full"
        style={{
          maxWidth: 360, background: 'var(--bg-card)', border: '1px solid var(--border)',
          boxShadow: '0 20px 50px rgba(28,63,42,0.25)', overflow: 'hidden',
          animation: 'cd-pop 0.18s cubic-bezier(0.16,1,0.3,1)',
        }}>
        {/* gold accent bar */}
        <div style={{ height: 4, background: 'linear-gradient(90deg,#C79226,#E8C578)' }} />
        <div className="p-6">
          {icon && <div className="mb-3 flex justify-center">{icon}</div>}
          <h3 className="font-bold text-center" style={{ fontSize: 18, color: 'var(--text-primary)' }}>{title}</h3>
          {message && (
            <div className="text-sm text-center mt-2" style={{ color: 'var(--text-secondary)', lineHeight: 1.6 }}>
              {message}
            </div>
          )}
          <div className="flex gap-3 mt-6">
            <button onClick={onCancel} disabled={loading}
              className="flex-1 py-2.5 rounded-xl text-sm font-semibold"
              style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-secondary)', cursor: loading ? 'not-allowed' : 'pointer' }}>
              {cancelLabel}
            </button>
            <button onClick={onConfirm} disabled={confirmBlocked}
              className="flex-1 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-center gap-2"
              style={{ background: 'linear-gradient(135deg,#1C3F2A,#2E6B50)', color: '#fff', border: 'none', cursor: confirmBlocked ? 'not-allowed' : 'pointer', opacity: confirmBlocked ? 0.6 : 1 }}>
              {loading && <span className="w-4 h-4 rounded-full border-2 animate-spin" style={{ borderColor: 'rgba(255,255,255,0.4)', borderTopColor: '#fff' }} />}
              {loading ? 'Processing…' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
      <style>{`
        @keyframes cd-fade { from { opacity: 0 } to { opacity: 1 } }
        @keyframes cd-pop { from { opacity: 0; transform: translateY(8px) scale(0.97) } to { opacity: 1; transform: none } }
      `}</style>
    </div>
  )
}
