'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { adminSupportSaveCategory, type ActionResult } from '@/lib/admin/support-actions'
import type { AdminCategory } from '@/lib/admin/support'

type Form = { id?: string; slug: string; name: string; description: string; icon: string; sortOrder: number; isActive: boolean }

export default function CategoryManager({ categories, canEdit }: { categories: AdminCategory[]; canEdit: boolean }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [err, setErr] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [form, setForm] = useState<Form | null>(null)

  const run = (fn: () => Promise<ActionResult>, after?: () => void) => {
    setErr(null); setOk(null)
    start(async () => {
      const r = await fn()
      if (!r.ok) setErr(r.error)
      else if (r.pending) { setOk('Submitted for approval — a senior admin will review it.'); after?.() }
      else { after?.(); router.refresh() }
    })
  }

  const openNew = () => {
    const maxOrder = categories.reduce((m, c) => Math.max(m, c.sortOrder), 0)
    setForm({ slug: '', name: '', description: '', icon: '', sortOrder: maxOrder + 1, isActive: true })
  }
  const openEdit = (c: AdminCategory) =>
    setForm({ id: c.id, slug: c.slug, name: c.name, description: c.description, icon: c.icon || '', sortOrder: c.sortOrder, isActive: c.isActive })

  const save = () => {
    if (!form) return
    run(() => adminSupportSaveCategory(form), () => setForm(null))
  }
  const toggle = (c: AdminCategory) =>
    run(() => adminSupportSaveCategory({ id: c.id, name: c.name, description: c.description, icon: c.icon || '', sortOrder: c.sortOrder, isActive: !c.isActive }))

  return (
    <>
      {err && <div className="adm-err adm-mb">{err}</div>}
      {ok && <div className="adm-ok adm-mb">{ok}</div>}

      {canEdit && (
        <div className="adm-toolbar" style={{ justifyContent: 'flex-end' }}>
          <button className="adm-btn primary" onClick={openNew} disabled={pending || !!form}>＋ Add category</button>
        </div>
      )}

      {/* editor */}
      {form && (
        <div className="adm-panel adm-mb">
          <div className="adm-panel-h"><h3>{form.id ? 'Edit category' : 'New category'}</h3></div>
          <div className="sup-cat-form">
            {!form.id && (
              <div className="sup-cat-field">
                <label>Slug <span className="muted">· stable id, lowercase (e.g. billing)</span></label>
                <input className="adm-input" value={form.slug} placeholder="billing"
                  onChange={(e) => setForm({ ...form, slug: e.target.value })} />
              </div>
            )}
            <div className="sup-cat-row">
              <div className="sup-cat-field" style={{ flex: 1 }}>
                <label>Name (English)</label>
                <input className="adm-input" value={form.name} placeholder="Wallet & Payments"
                  onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div className="sup-cat-field" style={{ width: 90 }}>
                <label>Icon</label>
                <input className="adm-input" value={form.icon} placeholder="👛" maxLength={4}
                  onChange={(e) => setForm({ ...form, icon: e.target.value })} />
              </div>
              <div className="sup-cat-field" style={{ width: 90 }}>
                <label>Order</label>
                <input className="adm-input" type="number" value={form.sortOrder}
                  onChange={(e) => setForm({ ...form, sortOrder: Number(e.target.value) })} />
              </div>
            </div>
            <div className="sup-cat-field">
              <label>Description (English)</label>
              <input className="adm-input" value={form.description} placeholder="Deposits, withdrawals, balances…"
                onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <label className="sup-cat-check">
              <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
              Active (shown to users)
            </label>
            {form.id && <p className="muted" style={{ fontSize: '.76rem' }}>Editing updates the English name/description; translations for other languages are preserved.</p>}
            <div className="sup-cat-actions">
              <button className="adm-btn primary" onClick={save} disabled={pending}>{form.id ? 'Save changes' : 'Create category'}</button>
              <button className="adm-btn ghost" onClick={() => setForm(null)} disabled={pending}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      <div className="adm-panel" style={{ padding: 0, overflow: 'hidden' }}>
        {categories.length === 0 ? (
          <div className="adm-empty">No categories yet.</div>
        ) : (
          <table className="adm-table adm-utable">
            <thead>
              <tr><th>Category</th><th>Slug</th><th>Order</th><th>Tickets</th><th>Status</th>{canEdit && <th></th>}</tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id} style={{ opacity: c.isActive ? 1 : 0.55 }}>
                  <td>
                    <div className="sup-cat-cell">
                      <span className="sup-cat-ico">{c.icon || '📩'}</span>
                      <div>
                        <div className="sup-cat-name">{c.name}</div>
                        {c.description && <div className="muted" style={{ fontSize: '.76rem' }}>{c.description}</div>}
                      </div>
                    </div>
                  </td>
                  <td className="muted">{c.slug}</td>
                  <td className="muted">{c.sortOrder}</td>
                  <td className="muted">{c.ticketCount}</td>
                  <td><span className={`adm-pill ${c.isActive ? 'active' : 'draft'}`}>{c.isActive ? 'Active' : 'Hidden'}</span></td>
                  {canEdit && (
                    <td>
                      <div className="adm-rowacts">
                        <button className="adm-rowbtn" disabled={pending} onClick={() => openEdit(c)}>Edit</button>
                        <button className="adm-rowbtn" disabled={pending} onClick={() => toggle(c)}>{c.isActive ? 'Hide' : 'Show'}</button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <style>{`
        .sup-cat-form { display:flex; flex-direction:column; gap:.8rem }
        .sup-cat-row { display:flex; gap:.7rem; flex-wrap:wrap }
        .sup-cat-field { display:flex; flex-direction:column; gap:.3rem }
        .sup-cat-field > label { font-size:.74rem; font-weight:700; color:var(--muted) }
        .sup-cat-check { display:flex; align-items:center; gap:.5rem; font-size:.84rem; color:var(--txt) }
        .sup-cat-actions { display:flex; gap:.5rem; margin-top:.3rem }
        .sup-cat-cell { display:flex; align-items:center; gap:.6rem }
        .sup-cat-ico { font-size:1.3rem }
        .sup-cat-name { font-weight:700; color:var(--txt); font-size:.88rem }
      `}</style>
    </>
  )
}
