'use client'

import { useTransition } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { enabledLocaleMetas, LOCALE_COOKIE } from '@/i18n/config'

/**
 * Language picker. Writes the chosen locale to a cookie and refreshes so the
 * server re-renders with the new locale + direction. Scales automatically as
 * more locales are enabled in i18n/config.ts.
 */
export default function LocaleSwitcher({ className }: { className?: string }) {
  const locale = useLocale()
  const t = useTranslations('common')
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const locales = enabledLocaleMetas()

  function onChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const next = e.target.value
    document.cookie = `${LOCALE_COOKIE}=${next};path=/;max-age=31536000;samesite=lax`
    startTransition(() => router.refresh())
  }

  return (
    <select
      aria-label={t('language')}
      value={locale}
      onChange={onChange}
      disabled={pending}
      className={className ?? 'lang-select'}
    >
      {locales.map((l) => (
        <option key={l.code} value={l.code}>
          {l.label}
        </option>
      ))}
    </select>
  )
}
