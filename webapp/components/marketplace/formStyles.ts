import type React from 'react'

/**
 * MY CLOVER — the create-wizard's field styling, extracted (marketplace M2).
 *
 * The values are lifted verbatim from `app/(dashboard)/create/page.tsx`, where they live as local
 * consts. M2's fields are destined for that same wizard in P1, so they have to sit beside the
 * existing ones without a seam — and three new components each re-typing the same six properties is
 * how the seam appears later, one padding value at a time.
 *
 * Inline objects rather than a stylesheet or a `<style>` tag: these render inside the dashboard's
 * client tree, and a component-scoped `<style>` is exactly what froze a Suspense boundary once
 * before (see component-style-tag-freezes-suspense).
 */

export const fieldStyle: React.CSSProperties = {
  background: 'var(--bg-input)', border: '1px solid var(--border)', color: 'var(--text-primary)',
  borderRadius: 12, padding: '11px 14px', width: '100%', outline: 'none', fontSize: 14,
  transition: 'border-color .18s, box-shadow .18s, background .18s',
}

export const labelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 7,
}

export const hintStyle: React.CSSProperties = {
  fontSize: '.75rem', color: 'var(--text-secondary)', marginTop: '.35rem',
}

export const errorStyle: React.CSSProperties = {
  fontSize: '.75rem', color: 'var(--err, #d94b4b)', marginTop: '.35rem',
}

/** The border a field wears while its value is invalid. */
export const invalidField: React.CSSProperties = { ...fieldStyle, borderColor: 'var(--err, #d94b4b)' }
