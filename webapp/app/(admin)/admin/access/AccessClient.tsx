'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import type { AdminListItem } from '@/lib/admin/access'
import {
  SECTIONS, GROUP_PRESETS, editableCapabilities, presetStateFor, detectGroupPreset,
  fullPermissions, viewOnlyPermissions, summarizeAccess, normalizeState,
  type PermState, type GroupPreset, type Section,
} from '@/lib/admin/capabilities'
import { setAdminPermissions, addAdmin, removeAdmin, searchUsersForPromotion } from '@/lib/admin/access-actions'
import type { PromotableUser } from '@/lib/admin/access'

/* ── line icons (match the admin sidebar's hand-built stroke style) ── */
const Svg = ({ children, cls }: { children: React.ReactNode; cls?: string }) => (
  <svg className={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
const IconCheck = () => <Svg><polyline points="20 6 9 17 4 12" /></Svg>
const IconClock = () => <Svg><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15 14" /></Svg>
const IconBlock = () => <Svg><circle cx="12" cy="12" r="9" /><line x1="6" y1="6" x2="18" y2="18" /></Svg>
const IconChevron = () => <Svg cls="acc-chev"><polyline points="6 9 12 15 18 9" /></Svg>
const IconPlus = () => <Svg><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></Svg>
const IconSearch = () => <Svg><circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></Svg>
const IconTrash = () => <Svg><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></Svg>
const IconShield = () => <Svg><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /></Svg>
const IconClose = () => <Svg><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></Svg>

const STATE_META: Record<PermState, { label: string; icon: React.ReactNode; cls: string }> = {
  allow: { label: 'Allow', icon: <IconCheck />, cls: 'allow' },
  approval: { label: 'Needs approval', icon: <IconClock />, cls: 'approval' },
  block: { label: 'Blocked', icon: <IconBlock />, cls: 'block' },
}

const initials = (name: string) => (name || '?').charAt(0).toUpperCase()
const nameOf = (a: { display_name: string | null; username: string | null; email: string | null }) =>
  a.display_name || a.username || a.email || 'Admin'

/** Build the full editable draft for an admin (every editable cap, defaulting to block). */
function draftFromPerms(perms: Record<string, PermState>): Record<string, PermState> {
  const d: Record<string, PermState> = {}
  for (const s of SECTIONS) for (const c of editableCapabilities(s, false)) {
    d[c.key] = normalizeState(c.key, perms[c.key] ?? 'block')
  }
  return d
}
const samePerms = (a: Record<string, PermState>, b: Record<string, PermState>) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) if ((a[k] ?? 'block') !== (b[k] ?? 'block')) return false
  return true
}

function Avatar({ url, name, big }: { url: string | null; name: string; big?: boolean }) {
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className={`acc-av ${big ? 'big' : ''}`} src={url} alt="" />
  }
  return <div className={`acc-av fallback ${big ? 'big' : ''}`}>{initials(name)}</div>
}

export default function AccessClient({ initialAdmins }: { initialAdmins: AdminListItem[] }) {
  const [admins, setAdmins] = useState<AdminListItem[]>(initialAdmins)
  const firstEditable = admins.find((a) => !a.isOwner) || admins[0]
  const [selectedId, setSelectedId] = useState<string | null>(firstEditable?.id ?? null)

  const selected = admins.find((a) => a.id === selectedId) || null

  // draft for the selected (editable) admin
  const [draft, setDraft] = useState<Record<string, PermState>>(() =>
    selected && !selected.isOwner ? draftFromPerms(selected.permissions) : {},
  )
  const [draftFor, setDraftFor] = useState<string | null>(selected && !selected.isOwner ? selected.id : null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [openPreset, setOpenPreset] = useState<string | null>(null)

  const [pending, start] = useTransition()
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [showAdd, setShowAdd] = useState(false)

  // load a different admin into the editor
  const select = (a: AdminListItem) => {
    setSelectedId(a.id)
    setMsg(null)
    setOpenPreset(null)
    if (a.isOwner) { setDraft({}); setDraftFor(null); return }
    setDraft(draftFromPerms(a.permissions))
    setDraftFor(a.id)
  }

  const dirty = useMemo(() => {
    if (!selected || selected.isOwner || draftFor !== selected.id) return false
    return !samePerms(draft, draftFromPerms(selected.permissions))
  }, [draft, draftFor, selected])

  const setCap = (key: string, state: PermState) => {
    setDraft((d) => ({ ...d, [key]: normalizeState(key, state) }))
  }
  const applyPreset = (section: Section, preset: Exclude<GroupPreset, 'custom'>) => {
    setDraft((d) => {
      const next = { ...d }
      for (const c of editableCapabilities(section, false)) next[c.key] = presetStateFor(section, c, preset)
      return next
    })
    setOpenPreset(null)
    setExpanded((e) => new Set(e).add(section.key))
  }

  const save = () => {
    if (!selected) return
    setMsg(null)
    start(async () => {
      const r = await setAdminPermissions(selected.id, draft)
      if (r.ok) {
        const perms = { ...draft }
        setAdmins((list) => list.map((a) => a.id === selected.id
          ? { ...a, permissions: perms, summary: summarizeAccess({ isOwner: false, permissions: perms }), hasAccessRow: true }
          : a))
        setMsg({ kind: 'ok', text: 'Permissions saved.' })
      } else setMsg({ kind: 'err', text: r.error })
    })
  }

  const remove = () => {
    if (!selected || selected.isOwner) return
    if (!window.confirm(`Remove ${nameOf(selected)} as an admin? They lose all admin access immediately.`)) return
    setMsg(null)
    start(async () => {
      const r = await removeAdmin(selected.id)
      if (r.ok) {
        const rest = admins.filter((a) => a.id !== selected.id)
        setAdmins(rest)
        const nextSel = rest.find((a) => !a.isOwner) || rest[0] || null
        if (nextSel) select(nextSel); else { setSelectedId(null); setDraftFor(null) }
      } else setMsg({ kind: 'err', text: r.error })
    })
  }

  const onAdded = (a: AdminListItem) => {
    setAdmins((list) => [...list, a])
    setShowAdd(false)
    select(a)
  }

  return (
    <div className="acc">
      {/* ── left: admin roster ── */}
      <aside className="acc-roster">
        <button type="button" className="acc-add" onClick={() => setShowAdd(true)}>
          <IconPlus /> <span>Add admin</span>
        </button>
        <div className="acc-roster-list">
          {admins.map((a) => {
            const name = nameOf(a)
            return (
              <button
                type="button"
                key={a.id}
                className={`acc-rcard ${a.id === selectedId ? 'sel' : ''}`}
                onClick={() => select(a)}
              >
                <Avatar url={a.avatar_url} name={name} />
                <div className="acc-rcard-txt">
                  <div className="acc-rcard-name">
                    {name}
                    {a.isOwner && <span className="acc-owner-pill"><IconShield /> Owner</span>}
                  </div>
                  <div className="acc-rcard-sub">{a.summary}</div>
                </div>
              </button>
            )
          })}
        </div>
      </aside>

      {/* ── right: editor ── */}
      <section className="acc-editor">
        {!selected ? (
          <div className="adm-empty">Select an admin to manage their access 🍃</div>
        ) : selected.isOwner ? (
          <div className="acc-owner-panel">
            <div className="acc-owner-ic"><IconShield /></div>
            <h3>{nameOf(selected)} · Platform owner</h3>
            <p>The owner always has full access to everything and is the only admin who can manage other admins and approve requests. This can’t be changed here.</p>
          </div>
        ) : (
          <>
            <div className="acc-editor-head">
              <div className="acc-editor-who">
                <Avatar url={selected.avatar_url} name={nameOf(selected)} big />
                <div>
                  <div className="acc-editor-name">{nameOf(selected)}</div>
                  <div className="acc-editor-mail">{selected.email || (selected.username ? `@${selected.username}` : selected.id.slice(0, 8))}</div>
                </div>
              </div>
              <div className="acc-editor-actions">
                <button type="button" className="acc-btn danger-ghost" onClick={remove} disabled={pending}>
                  <IconTrash /> Remove
                </button>
                <button type="button" className="acc-btn primary" onClick={save} disabled={!dirty || pending}>
                  {pending ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}
                </button>
              </div>
            </div>

            {msg && <div className={msg.kind === 'ok' ? 'adm-ok acc-mb' : 'adm-err acc-mb'}>{msg.text}</div>}

            <p className="acc-hint">
              Choose what this admin can do. <b>Allow</b> lets them act immediately, <b>Needs approval</b> queues
              their action for you to approve, <b>Blocked</b> hides it entirely.
            </p>

            <div className="acc-groups">
              {SECTIONS.map((section) => {
                const caps = editableCapabilities(section, false)
                if (caps.length === 0) return null
                const isOpen = expanded.has(section.key)
                const preset = detectGroupPreset(section, draft, false)
                const presetLabel = preset === 'custom'
                  ? 'Custom'
                  : GROUP_PRESETS.find((p) => p.key === preset)?.label ?? 'Custom'

                return (
                  <div className={`acc-group ${isOpen ? 'open' : ''}`} key={section.key}>
                    <div className="acc-group-head">
                      <button
                        type="button"
                        className="acc-group-toggle"
                        onClick={() => setExpanded((e) => { const n = new Set(e); if (n.has(section.key)) n.delete(section.key); else n.add(section.key); return n })}
                      >
                        <IconChevron />
                        <span className="acc-group-name">{section.label}</span>
                        <span className="acc-group-count">{caps.length}</span>
                      </button>

                      <div className="acc-preset">
                        <button
                          type="button"
                          className={`acc-preset-btn ${preset === 'custom' ? 'custom' : ''}`}
                          onClick={() => setOpenPreset((o) => (o === section.key ? null : section.key))}
                        >
                          {presetLabel} <IconChevron />
                        </button>
                        {openPreset === section.key && (
                          <>
                            <div className="acc-preset-scrim" onClick={() => setOpenPreset(null)} />
                            <div className="acc-preset-menu">
                              {GROUP_PRESETS.map((p) => (
                                <button type="button" key={p.key} className={preset === p.key ? 'on' : ''} onClick={() => applyPreset(section, p.key)}>
                                  {p.label}{preset === p.key && <IconCheck />}
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    {isOpen && (
                      <div className="acc-caps">
                        {caps.map((cap) => {
                          const cur = draft[cap.key] ?? 'block'
                          const states: PermState[] = cap.approvable ? ['allow', 'approval', 'block'] : ['allow', 'block']
                          return (
                            <div className="acc-cap" key={cap.key}>
                              <div className="acc-cap-txt">
                                <div className="acc-cap-label">{cap.label}</div>
                                <div className="acc-cap-desc">{cap.description}</div>
                              </div>
                              <div className="acc-seg" role="group" aria-label={cap.label}>
                                {states.map((s) => (
                                  <button
                                    type="button"
                                    key={s}
                                    title={STATE_META[s].label}
                                    className={`acc-seg-btn ${STATE_META[s].cls} ${cur === s ? 'on' : ''}`}
                                    onClick={() => setCap(cap.key, s)}
                                  >
                                    {STATE_META[s].icon}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </>
        )}
      </section>

      {showAdd && <AddAdminModal existing={admins} onClose={() => setShowAdd(false)} onAdded={onAdded} />}
    </div>
  )
}

/* ───────────────────────── add-admin modal ───────────────────────── */

type StartPreset = 'view' | 'full' | 'none'
const START_PRESETS: { key: StartPreset; label: string; desc: string }[] = [
  { key: 'view', label: 'View only', desc: 'Can open every section but change nothing.' },
  { key: 'full', label: 'Full access', desc: 'Can do everything except manage admins.' },
  { key: 'none', label: 'No access', desc: 'Starts blocked — you grant capabilities after.' },
]
const startPerms = (p: StartPreset): Record<string, PermState> =>
  p === 'full' ? fullPermissions() : p === 'view' ? viewOnlyPermissions() : {}

function AddAdminModal({
  existing, onClose, onAdded,
}: {
  existing: AdminListItem[]
  onClose: () => void
  onAdded: (a: AdminListItem) => void
}) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<PromotableUser[]>([])
  const [picked, setPicked] = useState<PromotableUser | null>(null)
  const [preset, setPreset] = useState<StartPreset>('view')
  const [searching, setSearching] = useState(false)
  const [adding, startAdd] = useTransition()
  const [err, setErr] = useState('')
  const seqRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // cancel a pending debounce timer when the modal unmounts
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])

  // Debounced search that ALWAYS settles the loading state (try/catch/finally) — a thrown or slow
  // server action surfaces an error instead of an endless "Searching…" spinner. A sequence guard
  // drops out-of-order responses so the newest keystroke always wins.
  const onSearch = (value: string) => {
    setQ(value)
    setPicked(null)
    setErr('')
    const trimmed = value.trim().replace(/^@+/, '') // usernames are stored without a leading "@"
    const seq = ++seqRef.current
    if (timerRef.current) clearTimeout(timerRef.current)
    if (trimmed.length < 2) { setResults([]); setSearching(false); return }
    setSearching(true)
    timerRef.current = setTimeout(async () => {
      try {
        const r = await searchUsersForPromotion(trimmed)
        if (seq !== seqRef.current) return // superseded by a newer keystroke
        if (r.ok) setResults(r.users)
        else { setResults([]); setErr(r.error) }
      } catch (e: any) {
        if (seq !== seqRef.current) return
        setResults([]); setErr(e?.message || 'Search failed — please try again')
      } finally {
        if (seq === seqRef.current) setSearching(false)
      }
    }, 250)
  }

  const confirm = () => {
    if (!picked) return
    setErr('')
    const perms = startPerms(preset)
    startAdd(async () => {
      const r = await addAdmin(picked.id, perms)
      if (!r.ok) { setErr(r.error); return }
      const name = picked.display_name || picked.username || picked.email || 'Admin'
      onAdded({
        id: picked.id, email: picked.email, username: picked.username, display_name: picked.display_name,
        avatar_url: picked.avatar_url, isOwner: false, permissions: perms,
        summary: summarizeAccess({ isOwner: false, permissions: perms }), hasAccessRow: true,
        note: null, lastLoginAt: null, createdAt: null,
      })
    })
  }

  return (
    <div className="acc-modal-scrim" onClick={onClose}>
      <div className="acc-modal" onClick={(e) => e.stopPropagation()}>
        <div className="acc-modal-head">
          <h3>Add an admin</h3>
          <button type="button" className="acc-modal-x" onClick={onClose}><IconClose /></button>
        </div>

        <label className="acc-srch">
          <IconSearch />
          <input
            autoFocus
            value={q}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search users by name, @username or email…"
            spellCheck={false}
          />
        </label>

        {err && <div className="adm-err acc-mb">{err}</div>}

        {!picked && (
          <div className="acc-srch-results">
            {q.trim().length < 2 ? (
              <div className="acc-srch-hint">Type at least 2 characters to search.</div>
            ) : searching ? (
              <div className="acc-srch-hint">Searching…</div>
            ) : results.length === 0 ? (
              <div className="acc-srch-hint">No matching users.</div>
            ) : results.map((u) => {
              const name = u.display_name || u.username || u.email || 'User'
              return (
                <button type="button" key={u.id} className="acc-srch-row" onClick={() => setPicked(u)}>
                  <Avatar url={u.avatar_url} name={name} />
                  <div className="acc-rcard-txt">
                    <div className="acc-rcard-name">{name}</div>
                    <div className="acc-rcard-sub">{u.username ? `@${u.username}` : u.email || u.id.slice(0, 8)}</div>
                  </div>
                </button>
              )
            })}
          </div>
        )}

        {picked && (
          <>
            <div className="acc-picked">
              <Avatar url={picked.avatar_url} name={picked.display_name || picked.username || 'User'} />
              <div className="acc-rcard-txt">
                <div className="acc-rcard-name">{picked.display_name || picked.username || picked.email}</div>
                <div className="acc-rcard-sub">{picked.email || (picked.username ? `@${picked.username}` : '')}</div>
              </div>
              <button type="button" className="acc-btn ghost sm" onClick={() => setPicked(null)}>Change</button>
            </div>

            <div className="acc-start">
              <div className="acc-start-label">Starting access</div>
              {START_PRESETS.map((p) => (
                <button
                  type="button"
                  key={p.key}
                  className={`acc-start-opt ${preset === p.key ? 'on' : ''}`}
                  onClick={() => setPreset(p.key)}
                >
                  <span className="acc-radio" />
                  <span>
                    <b>{p.label}</b>
                    <small>{p.desc}</small>
                  </span>
                </button>
              ))}
            </div>

            <div className="acc-modal-foot">
              <button type="button" className="acc-btn ghost" onClick={onClose} disabled={adding}>Cancel</button>
              <button type="button" className="acc-btn primary" onClick={confirm} disabled={adding}>
                {adding ? 'Adding…' : 'Add admin'}
              </button>
            </div>
            <p className="acc-start-foot">You can fine-tune every capability right after adding them.</p>
          </>
        )}
      </div>
    </div>
  )
}
