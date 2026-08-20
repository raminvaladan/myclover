import { createAdminClient } from '@/lib/supabase/admin'
import { getActiveNetwork } from '@/lib/admin/network'
import { roleDisplayName, ESCROW_WALLET_ROLES } from '@/lib/admin/finance'
import { getWalletBalance } from '@/lib/admin/users'

/**
 * MY CLOVER — the marketplace operator's data layer (AD2). SERVER-ONLY (service-role).
 *
 * ── Why this is a separate file from `marketplace.ts` ───────────────────────────────────────────
 * That one is the **arbitration desk**: it assembles one dispute in full so somebody can rule on it.
 * This is the **control room**: where the money is, what is stuck, and which clock is about to run
 * out. They answer different questions for different people, and the arbitration reads carry an
 * address and an accusation that nothing here should be able to reach by accident.
 *
 * ── What AD2 exists to fix ──────────────────────────────────────────────────────────────────────
 * Every phase from M3 onward added operator-visible state and no operator screen. By the close of A4
 * the gap was: two escrow wallets whose balance was shown with **no indication of whose money it
 * is**; escrows and fulfilments with running deadlines and no list; and — the sharpest one — an
 * auction capture that can park in an UNKNOWN state, raise a `crit` alert and require a human to
 * resolve it against the chain, with no screen anywhere that shows `capture_error`,
 * `capture_attempts` or the transaction it is waiting on.
 *
 * ── 🩸 The rule every read here follows ─────────────────────────────────────────────────────────
 * **Never re-derive a number the database already asserts.** The settlement audit, the wallet split
 * and the fulfilment deadlines are read from `escrow_settlement_audit()`, `escrow_wallet_accounting()`
 * and the rows themselves. A screen that recomputed them from the parts would agree with itself and
 * prove nothing — the same argument `/admin/games/finance` makes about `game_settlement_audit()`.
 */

const sun = (v: unknown) => Number(v ?? 0) / 1e6
const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000001'

/* ═══════════════════════════ the wallets, split ═══════════════════════════ */

export interface EscrowWalletSplit {
  role: string
  label: string
  sourceKind: 'lottery' | 'auction'
  /** 🚨 `null` = no wallet on the ACTIVE network, or the chain could not be asked. Never "zero". */
  address: string | null
  walletId: string | null
  balance: number | null
  openEscrows: number
  fundedIn: number
  paidOut: number
  owedTotal: number
  platformOwed: number
  userOwed: number
  inFlight: number
  failedEscrows: number
  /**
   * balance − owedTotal, floored at 0. **Presentational only.** These wallets are absent from
   * `SWEEP_ROLES` and stay absent: knowing the platform's share is what §2.5 required before a sweep
   * could ever be built, not permission to build one. Shown so an operator can see the wallet is
   * solvent, and labelled on the page as not sweepable.
   */
  headroom: number | null
}

/**
 * Both escrow wallets on the active network, each with the §2.5 split.
 *
 * 🩸 A missing wallet renders as a GAP, not as zeroes — `getGameWallets` paid for that lesson after
 * the mainnet cutover left the game escrow on testnet, the section vanished entirely, and the screen
 * that told operators to "generate one in Settings" pointed at a button that was not there. Balance
 * and headroom stay `null` when unknown, because on a money screen "unknown" and "nothing" must not
 * look alike.
 */
export async function getEscrowWallets(): Promise<EscrowWalletSplit[]> {
  const db = createAdminClient()
  const network = (await getActiveNetwork()).dbValue

  const { data: wallets } = await db
    .from('platform_wallets')
    .select('role, address, wallet_id, is_active')
    .in('role', ESCROW_WALLET_ROLES as unknown as string[])
    .eq('network', network)
    .eq('is_active', true)

  const byRole = new Map(
    ((wallets || []) as { role: string; address: string; wallet_id: string | null }[]).map((w) => [w.role, w]),
  )

  return Promise.all(
    ESCROW_WALLET_ROLES.map(async (role) => {
      // The arm of `escrows` this wallet holds. Derived from the role rather than listed twice, so
      // the pairing cannot drift the way a second lookup table would.
      const sourceKind: 'lottery' | 'auction' = role === 'auction_escrow_wallet' ? 'auction' : 'lottery'
      const w = byRole.get(role)

      const [{ data: acctRows }, bal] = await Promise.all([
        db.rpc('escrow_wallet_accounting', { p_source_kind: sourceKind, p_network: network }),
        w ? getWalletBalance(w.address, SYSTEM_USER_ID) : Promise.resolve(null),
      ])
      const a = (Array.isArray(acctRows) ? acctRows[0] : acctRows) || {}

      const owedTotal = sun(a.res_owed_total_sun)
      const balance = bal ? bal.trx : null

      return {
        role,
        label: roleDisplayName(role),
        sourceKind,
        address: w?.address ?? null,
        walletId: w?.wallet_id ?? null,
        balance,
        openEscrows: Number(a.res_open_escrows ?? 0),
        fundedIn: sun(a.res_funded_sun),
        paidOut: sun(a.res_paid_out_sun),
        owedTotal,
        platformOwed: sun(a.res_platform_owed_sun),
        userOwed: sun(a.res_user_owed_sun),
        inFlight: sun(a.res_in_flight_sun),
        failedEscrows: Number(a.res_failed_escrows ?? 0),
        headroom: balance === null ? null : Math.max(0, balance - owedTotal),
      }
    }),
  )
}

/* ═══════════════════════════ the overview ═══════════════════════════ */

export interface AuditProblem {
  escrowId: string
  status: string
  amountSun: number
  paidSun: number
  problem: string
}

export interface MarketplaceOverview {
  networkLabel: string
  wallets: EscrowWalletSplit[]
  /** `escrow_settlement_audit()`, run live. An EMPTY result is the healthy answer. */
  problems: AuditProblem[]
  counts: {
    escrowsOpen: number
    fulfilmentsLive: number
    fulfilmentsOverdue: number
    disputesOpen: number
    auctionsLive: number
    auctionsSettling: number
    /** The one state with no other screen: a capture that has been tried and has not landed. */
    capturesStuck: number
    offersLive: number
  }
}

/**
 * Everything the control room shows above the fold, in one read.
 *
 * `escrow_settlement_audit()` is asked rather than re-implemented, for the reason
 * `/admin/games/finance` states about its own audit: every invariant is asserted at WRITE time, so
 * this function can only ever find rows that bypassed the machine entirely. Re-deriving it here
 * would produce a second opinion that agrees with the first by construction.
 */
export async function getMarketplaceOverview(): Promise<MarketplaceOverview> {
  const db = createAdminClient()
  const net = await getActiveNetwork()

  const [wallets, audit, escrowsOpen, fulLive, fulOverdue, disputesOpen, auctionsLive, auctionsSettling, stuck, offers] =
    await Promise.all([
      getEscrowWallets(),
      db.rpc('escrow_settlement_audit'),
      db.from('escrows').select('id', { count: 'exact', head: true })
        .not('status', 'in', '("released","compensated","refunded")'),
      db.from('fulfillments').select('id', { count: 'exact', head: true })
        .in('status', ['awaiting_address', 'address_provided', 'shipped']),
      // Overdue is asked of the ROW's own deadline, not recomputed from a settings value: the
      // deadline was stamped when the state was entered, and an operator changing `ship_days`
      // afterwards must not retroactively make a parcel late.
      db.from('fulfillments').select('id', { count: 'exact', head: true })
        .in('status', ['awaiting_address', 'address_provided', 'shipped'])
        .or(`address_due_at.lt.${new Date().toISOString()},ship_due_at.lt.${new Date().toISOString()}`),
      db.from('disputes').select('id', { count: 'exact', head: true }).eq('status', 'open'),
      db.from('auctions').select('id', { count: 'exact', head: true }).eq('status', 'live'),
      db.from('auctions').select('id', { count: 'exact', head: true }).eq('status', 'settling'),
      // 🩸 THE count AD2 exists for. A capture that has been attempted and has not landed is the one
      // marketplace state with no other surface anywhere: the sweeper will not retry an UNKNOWN
      // outcome by design, so nothing moves until a person looks.
      db.from('auctions').select('id', { count: 'exact', head: true })
        .eq('status', 'settling').gt('capture_attempts', 0),
      db.from('auction_second_chances').select('id', { count: 'exact', head: true }).eq('status', 'offered'),
    ])

  const problems = ((audit.data || []) as {
    escrow_id: string; status: string; amount_sun: number | string; paid_sun: number | string; problem: string
  }[]).map((p) => ({
    escrowId: p.escrow_id,
    status: p.status,
    amountSun: Number(p.amount_sun ?? 0),
    paidSun: Number(p.paid_sun ?? 0),
    problem: p.problem,
  }))

  return {
    networkLabel: net.label,
    wallets,
    problems,
    counts: {
      escrowsOpen: escrowsOpen.count ?? 0,
      fulfilmentsLive: fulLive.count ?? 0,
      fulfilmentsOverdue: fulOverdue.count ?? 0,
      disputesOpen: disputesOpen.count ?? 0,
      auctionsLive: auctionsLive.count ?? 0,
      auctionsSettling: auctionsSettling.count ?? 0,
      capturesStuck: stuck.count ?? 0,
      offersLive: offers.count ?? 0,
    },
  }
}

/* ═══════════════════════════ escrows ═══════════════════════════ */

export interface EscrowRow {
  id: string
  sourceKind: 'lottery' | 'auction'
  sourceId: string | null
  productTitle: string
  status: string
  resolution: string | null
  amountSun: number
  sellerShareSun: number
  platformFeeSun: number
  postageAwardSun: number
  network: string
  sellerName: string | null
  beneficiaryName: string | null
  createdAt: string
  fundedAt: string | null
  closedAt: string | null
  failureReason: string | null
  redrawCount: number
  fulfilmentStatus: string | null
  /** The next deadline this escrow's live fulfilment is running against, if any. */
  dueAt: string | null
}

const ESCROW_SELECT =
  'id, source_kind, lottery_id, auction_id, status, resolution, amount_sun, seller_share_sun, ' +
  'platform_fee_sun, postage_award_sun, network, seller_id, beneficiary_id, created_at, funded_at, ' +
  'closed_at, failure_reason, redraw_count, products(title)'

type EscrowDbRow = {
  id: string; source_kind: 'lottery' | 'auction'; lottery_id: string | null; auction_id: string | null
  status: string; resolution: string | null
  amount_sun: number | string; seller_share_sun: number | string; platform_fee_sun: number | string
  postage_award_sun: number | string; network: string
  seller_id: string; beneficiary_id: string
  created_at: string; funded_at: string | null; closed_at: string | null
  failure_reason: string | null; redraw_count: number | string
  products: { title: string } | null
}

/** Display names for a set of user ids, in one read. */
async function displayNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))]
  if (uniq.length === 0) return new Map()
  const db = createAdminClient()
  const { data } = await db.from('users').select('id, username, display_name').in('id', uniq)
  return new Map(
    ((data || []) as { id: string; username: string | null; display_name: string | null }[])
      .map((u) => [u.id, u.display_name || (u.username ? `@${u.username}` : u.id.slice(0, 8))]),
  )
}

export type EscrowFilter = 'open' | 'problem' | 'closed' | 'all'

/**
 * The escrow monitor. Open first, oldest first — the only thing that gets worse with time here is a
 * pot sitting still.
 *
 * 🩸 Paginated DB-side. AD1's `listLotteries` scar: fetching every row and slicing it in JS reads
 * fine on a table with 16 rows and stops being viable exactly when somebody needs this screen most.
 */
export async function listEscrows(
  filter: EscrowFilter = 'open',
  page = 1,
  perPage = 25,
): Promise<{ rows: EscrowRow[]; total: number }> {
  const db = createAdminClient()

  let q = db.from('escrows').select(ESCROW_SELECT, { count: 'exact' })
  if (filter === 'open') q = q.not('status', 'in', '("released","compensated","refunded")')
  else if (filter === 'closed') q = q.in('status', ['released', 'compensated', 'refunded'])
  else if (filter === 'problem') q = q.eq('status', 'failed')

  const from = (Math.max(1, page) - 1) * perPage
  const { data, count, error } = await q
    .order('created_at', { ascending: false })
    .range(from, from + perPage - 1)
  if (error) return { rows: [], total: 0 }

  const rows = (data || []) as unknown as EscrowDbRow[]
  const names = await displayNames(rows.flatMap((r) => [r.seller_id, r.beneficiary_id]))

  // The LIVE fulfilment per escrow — the one with the highest round. A re-drawn escrow has several
  // and all but one are terminal by design, so joining them all would report every re-draw as a
  // second delivery. `escrow_settlement_audit()` makes the same choice for the same reason.
  const fulByEscrow = new Map<string, { status: string; dueAt: string | null }>()
  if (rows.length) {
    const { data: fuls } = await db
      .from('fulfillments')
      .select('escrow_id, status, round, address_due_at, ship_due_at, confirm_due_at, created_at')
      .in('escrow_id', rows.map((r) => r.id))
      .order('round', { ascending: false })
      .order('created_at', { ascending: false })
    for (const f of (fuls || []) as {
      escrow_id: string; status: string; address_due_at: string | null
      ship_due_at: string | null; confirm_due_at: string | null
    }[]) {
      if (fulByEscrow.has(f.escrow_id)) continue // the first is the live one — ordered above
      const dueAt =
        f.status === 'awaiting_address' ? f.address_due_at
          : f.status === 'address_provided' ? f.ship_due_at
            : f.status === 'shipped' ? f.confirm_due_at
              : null
      fulByEscrow.set(f.escrow_id, { status: f.status, dueAt })
    }
  }

  return {
    rows: rows.map((r) => ({
      id: r.id,
      sourceKind: r.source_kind,
      sourceId: r.source_kind === 'auction' ? r.auction_id : r.lottery_id,
      productTitle: r.products?.title ?? '',
      status: r.status,
      resolution: r.resolution,
      amountSun: Number(r.amount_sun ?? 0),
      sellerShareSun: Number(r.seller_share_sun ?? 0),
      platformFeeSun: Number(r.platform_fee_sun ?? 0),
      postageAwardSun: Number(r.postage_award_sun ?? 0),
      network: r.network,
      sellerName: names.get(r.seller_id) ?? null,
      beneficiaryName: names.get(r.beneficiary_id) ?? null,
      createdAt: r.created_at,
      fundedAt: r.funded_at,
      closedAt: r.closed_at,
      failureReason: r.failure_reason,
      redrawCount: Number(r.redraw_count ?? 0),
      fulfilmentStatus: fulByEscrow.get(r.id)?.status ?? null,
      dueAt: fulByEscrow.get(r.id)?.dueAt ?? null,
    })),
    total: count ?? 0,
  }
}

/* ═══════════════════════════ auctions ═══════════════════════════ */

export interface AuctionRow {
  id: string
  productTitle: string
  status: string
  network: string
  sellerName: string | null
  winnerName: string | null
  startPriceSun: number
  currentBidSun: number | null
  winningBidSun: number | null
  hasReserve: boolean
  commissionPercent: number
  bidCount: number
  endsAt: string
  endedAt: string | null
  captureAttempts: number
  captureError: string | null
  captureTransactionId: string | null
  /** Set once the capture confirms — the link from an auction to its escrow. */
  escrowId: string | null
}

const AUCTION_SELECT =
  'id, product_id, seller_id, network, status, start_price_sun, reserve_price_sun, bid_increment_sun, ' +
  'current_bid_sun, winner_id, winning_bid_sun, commission_percent, ends_at, ended_at, created_at, ' +
  'capture_attempts, capture_error, capture_transaction_id, products(title)'

type AuctionDbRow = {
  id: string; product_id: string; seller_id: string; network: string; status: string
  start_price_sun: number | string; reserve_price_sun: number | string | null
  bid_increment_sun: number | string; current_bid_sun: number | string | null
  winner_id: string | null; winning_bid_sun: number | string | null
  commission_percent: number; ends_at: string; ended_at: string | null; created_at: string
  capture_attempts: number; capture_error: string | null; capture_transaction_id: string | null
  products: { title: string } | null
}

export type AuctionFilter = 'live' | 'settling' | 'stuck' | 'done' | 'all'

/**
 * The auction console.
 *
 * 🩸 The `stuck` filter is the reason this screen exists. A capture whose outcome came back UNKNOWN
 * keeps its claim on purpose — re-sending a transfer that may have landed is how one auction charges
 * two people — so the sweeper deliberately will not retry it. That is correct and it means **nothing
 * moves until a human looks**, which was impossible before this page.
 */
export async function listAuctions(
  filter: AuctionFilter = 'live',
  page = 1,
  perPage = 25,
): Promise<{ rows: AuctionRow[]; total: number }> {
  const db = createAdminClient()

  let q = db.from('auctions').select(AUCTION_SELECT, { count: 'exact' })
  if (filter === 'live') q = q.in('status', ['scheduled', 'live'])
  else if (filter === 'settling') q = q.eq('status', 'settling')
  else if (filter === 'stuck') q = q.eq('status', 'settling').gt('capture_attempts', 0)
  else if (filter === 'done') q = q.in('status', ['sold', 'unsold', 'cancelled'])

  const from = (Math.max(1, page) - 1) * perPage
  const { data, count, error } = await q
    .order('created_at', { ascending: false })
    .range(from, from + perPage - 1)
  if (error) return { rows: [], total: 0 }

  const rows = (data || []) as unknown as AuctionDbRow[]
  const names = await displayNames(rows.flatMap((r) => [r.seller_id, r.winner_id]))

  // Bid counts and escrow links, batched. One query each rather than one per row: this list is
  // exactly where an N+1 would land on the slowest connection in the building.
  const bidCounts = new Map<string, number>()
  const escrowByAuction = new Map<string, string>()
  if (rows.length) {
    const ids = rows.map((r) => r.id)
    const [{ data: bids }, { data: escrows }] = await Promise.all([
      db.from('auction_bids').select('auction_id').in('auction_id', ids),
      db.from('escrows').select('id, auction_id').in('auction_id', ids),
    ])
    for (const b of (bids || []) as { auction_id: string }[]) {
      bidCounts.set(b.auction_id, (bidCounts.get(b.auction_id) ?? 0) + 1)
    }
    for (const e of (escrows || []) as { id: string; auction_id: string }[]) {
      escrowByAuction.set(e.auction_id, e.id)
    }
  }

  return {
    rows: rows.map((r) => ({
      id: r.id,
      productTitle: r.products?.title ?? '',
      status: r.status,
      network: r.network,
      sellerName: names.get(r.seller_id) ?? null,
      winnerName: r.winner_id ? names.get(r.winner_id) ?? null : null,
      startPriceSun: Number(r.start_price_sun ?? 0),
      currentBidSun: r.current_bid_sun === null ? null : Number(r.current_bid_sun),
      winningBidSun: r.winning_bid_sun === null ? null : Number(r.winning_bid_sun),
      // 🎯 Whether a reserve EXISTS, never its value — the same rule the public board follows. An
      // admin screen is not a reason to start carrying the number around in a payload.
      hasReserve: r.reserve_price_sun !== null,
      commissionPercent: Number(r.commission_percent ?? 0),
      bidCount: bidCounts.get(r.id) ?? 0,
      endsAt: r.ends_at,
      endedAt: r.ended_at,
      captureAttempts: Number(r.capture_attempts ?? 0),
      captureError: r.capture_error,
      captureTransactionId: r.capture_transaction_id,
      escrowId: escrowByAuction.get(r.id) ?? null,
    })),
    total: count ?? 0,
  }
}

/* ═══════════════════════════ one auction, in full ═══════════════════════════ */

export interface AuctionBidRow {
  id: string
  bidderName: string | null
  bidderId: string
  amountSun: number
  maxSun: number
  kind: string
  status: string
  createdAt: string
}

export interface AuctionLedgerRow {
  id: string
  kind: string
  userName: string | null
  amountSun: number
  releasedAt: string | null
  transactionId: string | null
  note: string | null
  createdAt: string
}

export interface SecondChanceRow {
  id: string
  userName: string | null
  amountSun: number
  status: string
  dueAt: string
  respondedAt: string | null
  createdAt: string
}

export interface AuctionDetail extends AuctionRow {
  productId: string
  sellerId: string
  winnerId: string | null
  reserveMet: boolean | null
  bids: AuctionBidRow[]
  ledger: AuctionLedgerRow[]
  offers: SecondChanceRow[]
  /** The capture transaction itself — its hash is what an operator takes to the chain. */
  captureTx: { id: string; status: string; txHash: string | null; amountSun: number; createdAt: string } | null
  liveHoldSun: number
}

/**
 * One auction, with everything an operator needs to resolve it by hand.
 *
 * 🩸 **The reserve's VALUE is served here and nowhere else.** `reserveMet` is a boolean on every other
 * surface, deliberately — a reserve whose number is public is not a reserve. An admin resolving a
 * stuck settlement genuinely needs to know whether the price cleared it, so the boolean is computed
 * HERE, server-side, and the number still never leaves this function.
 */
export async function getAuctionDetail(id: string): Promise<AuctionDetail | null> {
  const db = createAdminClient()

  const { data, error } = await db.from('auctions').select(AUCTION_SELECT).eq('id', id).maybeSingle()
  if (error || !data) return null
  const a = data as unknown as AuctionDbRow & { reserve_price_sun: number | string | null }

  const [{ data: bids }, { data: ledger }, { data: offers }, { data: escrow }] = await Promise.all([
    db.from('auction_bids').select('id, bidder_id, amount_sun, max_sun, kind, status, created_at')
      .eq('auction_id', id).order('created_at', { ascending: false }),
    db.from('auction_ledger').select('id, user_id, kind, amount_sun, released_at, transaction_id, note, created_at')
      .eq('auction_id', id).order('created_at', { ascending: false }),
    db.from('auction_second_chances').select('id, user_id, amount_sun, status, due_at, responded_at, created_at')
      .eq('auction_id', id).order('created_at', { ascending: false }),
    db.from('escrows').select('id').eq('auction_id', id).maybeSingle(),
  ])

  const bidRows = (bids || []) as { id: string; bidder_id: string; amount_sun: number | string; max_sun: number | string; kind: string; status: string; created_at: string }[]
  const ledRows = (ledger || []) as { id: string; user_id: string | null; kind: string; amount_sun: number | string; released_at: string | null; transaction_id: string | null; note: string | null; created_at: string }[]
  const offRows = (offers || []) as { id: string; user_id: string; amount_sun: number | string; status: string; due_at: string; responded_at: string | null; created_at: string }[]

  const names = await displayNames([
    a.seller_id, a.winner_id,
    ...bidRows.map((b) => b.bidder_id),
    ...ledRows.map((l) => l.user_id),
    ...offRows.map((o) => o.user_id),
  ])

  let captureTx: AuctionDetail['captureTx'] = null
  if (a.capture_transaction_id) {
    const { data: tx } = await db
      .from('transactions')
      .select('id, status, tx_hash, amount, created_at')
      .eq('id', a.capture_transaction_id)
      .maybeSingle()
    if (tx) {
      const t = tx as { id: string; status: string; tx_hash: string | null; amount: number | string; created_at: string }
      captureTx = { id: t.id, status: t.status, txHash: t.tx_hash, amountSun: Number(t.amount ?? 0), createdAt: t.created_at }
    }
  }

  const reserve = a.reserve_price_sun === null ? null : Number(a.reserve_price_sun)
  const board = a.current_bid_sun === null ? null : Number(a.current_bid_sun)

  return {
    id: a.id,
    productId: a.product_id,
    productTitle: a.products?.title ?? '',
    status: a.status,
    network: a.network,
    sellerId: a.seller_id,
    sellerName: names.get(a.seller_id) ?? null,
    winnerId: a.winner_id,
    winnerName: a.winner_id ? names.get(a.winner_id) ?? null : null,
    startPriceSun: Number(a.start_price_sun ?? 0),
    currentBidSun: board,
    winningBidSun: a.winning_bid_sun === null ? null : Number(a.winning_bid_sun),
    hasReserve: reserve !== null,
    // Computed here so the NUMBER stays server-side. See the header.
    reserveMet: reserve === null ? null : (board ?? 0) >= reserve,
    commissionPercent: Number(a.commission_percent ?? 0),
    bidCount: bidRows.length,
    endsAt: a.ends_at,
    endedAt: a.ended_at,
    captureAttempts: Number(a.capture_attempts ?? 0),
    captureError: a.capture_error,
    captureTransactionId: a.capture_transaction_id,
    escrowId: (escrow as { id: string } | null)?.id ?? null,
    captureTx,
    liveHoldSun: ledRows
      .filter((l) => l.kind === 'bid_hold' && l.released_at === null)
      .reduce((s, l) => s + Number(l.amount_sun ?? 0), 0),
    bids: bidRows.map((b) => ({
      id: b.id,
      bidderId: b.bidder_id,
      bidderName: names.get(b.bidder_id) ?? null,
      amountSun: Number(b.amount_sun ?? 0),
      maxSun: Number(b.max_sun ?? 0),
      kind: b.kind,
      status: b.status,
      createdAt: b.created_at,
    })),
    ledger: ledRows.map((l) => ({
      id: l.id,
      kind: l.kind,
      userName: l.user_id ? names.get(l.user_id) ?? null : null,
      amountSun: Number(l.amount_sun ?? 0),
      releasedAt: l.released_at,
      transactionId: l.transaction_id,
      note: l.note,
      createdAt: l.created_at,
    })),
    offers: offRows.map((o) => ({
      id: o.id,
      userName: names.get(o.user_id) ?? null,
      amountSun: Number(o.amount_sun ?? 0),
      status: o.status,
      dueAt: o.due_at,
      respondedAt: o.responded_at,
      createdAt: o.created_at,
    })),
  }
}
