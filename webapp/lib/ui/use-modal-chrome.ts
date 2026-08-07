'use client'

import { useEffect } from 'react'

/**
 * Mark the page as having a modal open, so the app's own floating chrome gets out of the way.
 *
 * <p>Today that means one thing: the "Replay tour" FAB sits at z-index 9990 — deliberately above
 * everything, because the tour has to be reachable from any screen — and on a phone it lands squarely on
 * a receipt's Share/PDF buttons. `body.app-modal-open` hides it for as long as a modal is up. Same shape
 * as the chat drawer's `db-chat-open`, so there is one way to do this rather than two.</p>
 *
 * <p><b>The count is not decoration.</b> These modals stack for real — buying a ticket opens the purchase
 * modal, which opens the receipt on success, and for a moment both are mounted. A plain add/remove would
 * have the first one to unmount clear the class while the second is still on screen, putting the FAB back
 * on top of the receipt. Only the last one out turns the lights off.</p>
 */
let openModals = 0

export function useModalChrome(open: boolean = true): void {
  useEffect(() => {
    if (!open) return
    openModals += 1
    document.body.classList.add('app-modal-open')
    return () => {
      openModals = Math.max(0, openModals - 1)
      if (openModals === 0) document.body.classList.remove('app-modal-open')
    }
  }, [open])
}
