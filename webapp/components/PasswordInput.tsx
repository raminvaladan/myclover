'use client'

import { forwardRef, useState } from 'react'

interface PasswordInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean
  /** Accessible label for the reveal toggle when the password is hidden. */
  showLabel: string
  /** Accessible label for the reveal toggle when the password is shown. */
  hideLabel: string
}

/**
 * Password field with an inline show/hide eye toggle. Forwards its ref + all
 * native props (so react-hook-form's `register()` spread works unchanged) and
 * only owns the local reveal state. Styled by `.au-pass` / `.au-eye` in auth.css.
 */
const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(function PasswordInput(
  { invalid, showLabel, hideLabel, className, ...rest },
  ref,
) {
  const [show, setShow] = useState(false)

  return (
    <div className="au-pass">
      <input
        ref={ref}
        {...rest}
        type={show ? 'text' : 'password'}
        className={`au-input au-input--pass ${invalid ? 'au-input--err' : ''} ${className ?? ''}`.trim()}
      />
      <button
        type="button"
        className="au-eye"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? hideLabel : showLabel}
        aria-pressed={show}
        tabIndex={-1}
      >
        {show ? (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
            <line x1="1" y1="1" x2="23" y2="23" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  )
})

export default PasswordInput
