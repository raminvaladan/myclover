'use client'

/**
 * The transparency panel: everything a viewer needs to trust (and later independently verify) the
 * draw. The commitment + participants hash + blockchain beacon are shown from the moment the lottery
 * is sealed; the secret server seed + master seed are revealed ONLY after completion (the backend
 * withholds them until then so nobody can precompute the outcome mid-show). Phase 5 ships the
 * open-source checker these values feed.
 */

import { useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import LottieIcon from '@/components/LottieIcon'
import { explorerBlockUrl, networkFromDbValue } from '@/lib/network'
import type { DrawFair } from './types'

function shortHash(h: string, head = 10, tail = 8): string {
  if (h.length <= head + tail + 1) return h
  return `${h.slice(0, head)}…${h.slice(-tail)}`
}

function HashRow({
  label,
  hint,
  value,
  href,
  linkLabel,
}: {
  label: string
  hint?: string
  value: string
  href?: string
  linkLabel?: string
}) {
  const [copied, setCopied] = useState(false)
  const t = useTranslations('liveDraw')
  const copy = () => {
    navigator.clipboard?.writeText(value).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1600)
      },
      () => {},
    )
  }
  return (
    <div className="py-2.5" style={{ borderTop: '1px solid rgba(255,255,255,0.06)' }}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase" style={{ letterSpacing: '0.08em', color: 'rgba(255,255,255,0.55)' }}>
          {label}
        </span>
        <div className="flex items-center gap-2 flex-shrink-0">
          {href && (
            <a href={href} target="_blank" rel="noopener noreferrer" className="text-[11px] hover:underline" style={{ color: 'var(--gold-lite)' }}>
              {linkLabel} ↗
            </a>
          )}
          <button
            onClick={copy}
            className="text-[11px] px-1.5 py-0.5 rounded-md transition-colors"
            style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)', color: copied ? 'var(--gold-lite)' : 'rgba(255,255,255,0.6)', cursor: 'pointer' }}
          >
            {copied ? t('copied') : t('copy')}
          </button>
        </div>
      </div>
      <p className="font-mono mt-1 break-all" style={{ fontSize: 12, color: '#cfe4d8' }}>
        {shortHash(value)}
      </p>
      {hint && (
        <p className="mt-0.5" style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', lineHeight: 1.4 }}>
          {hint}
        </p>
      )}
    </div>
  )
}

export default function ProvablyFairPanel({ fair, lotteryId }: { fair: DrawFair; lotteryId?: string }) {
  const t = useTranslations('liveDraw')
  const tv = useTranslations('verify')
  const { beacon } = fair
  const netCode = networkFromDbValue(beacon.network)
  const hasBeacon = beacon.block_height != null && !!beacon.block_hash

  return (
    <div
      className="rounded-2xl p-4"
      style={{ background: 'rgba(0,0,0,0.22)', border: '1px solid rgba(255,255,255,0.08)' }}
    >
      <div className="flex items-center gap-2 pb-1">
        <span aria-hidden style={{ fontSize: 15 }}>🛡️</span>
        <p className="text-sm font-bold" style={{ color: 'var(--gold-lite)', letterSpacing: '0.04em' }}>
          {t('fairTitle')}
        </p>
      </div>
      <p style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.45)', lineHeight: 1.5 }}>{t('fairIntro')}</p>

      {fair.commitment && <HashRow label={t('commitment')} hint={t('commitmentHint')} value={fair.commitment} />}
      {fair.participantsHash && <HashRow label={t('participantsHash')} hint={t('participantsHint')} value={fair.participantsHash} />}
      {hasBeacon && (
        <HashRow
          label={t('beacon')}
          hint={t('beaconHint')}
          value={beacon.block_hash as string}
          href={explorerBlockUrl(beacon.block_height as number, netCode)}
          linkLabel={t('block', { height: beacon.block_height as number })}
        />
      )}

      {fair.serverSeed && fair.masterSeed ? (
        <>
          <HashRow label={t('serverSeed')} hint={t('serverSeedHint')} value={fair.serverSeed} />
          <HashRow label={t('masterSeed')} hint={t('masterSeedHint')} value={fair.masterSeed} />
          <p className="mt-2.5 flex items-center gap-1.5" style={{ fontSize: 11, color: 'var(--gold-lite)' }}>
            <span aria-hidden>✓</span> {t('seedsRevealed')}
          </p>
          {lotteryId && (
            <Link
              href={`/verify/${lotteryId}`}
              className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold px-3.5 py-2 rounded-full transition-colors w-full justify-center"
              style={{ background: 'rgba(232,197,120,0.14)', border: '1px solid rgba(232,197,120,0.35)', color: 'var(--gold-lite)' }}
            >
              <LottieIcon src="/lottie/success_status.json" style={{ width: 20, height: 20, flexShrink: 0 }} /> {tv('title')} →
            </Link>
          )}
        </>
      ) : (
        <p className="mt-3 flex items-center gap-1.5 pt-2.5" style={{ fontSize: 11, color: 'rgba(255,255,255,0.4)', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
          <span aria-hidden>🔒</span> {t('seedsHidden')}
        </p>
      )}
    </div>
  )
}
