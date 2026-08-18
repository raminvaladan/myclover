'use server'

import { gateAction } from './gate'
import type { GateResult } from './registry'

/**
 * MY CLOVER — the arbitration desk's server actions (marketplace M4).
 *
 * One line each, on purpose. Everything that matters — the capability, the sentence a second admin
 * reads in the approval queue, the audit entry, and the DB function that actually settles — lives in
 * the registry, so an action here cannot quietly do something the queue described differently.
 */

export interface RuleDisputeInput {
  disputeId: string
  verdict: 'release_to_seller' | 'compensate_winner' | 'redraw'
  /** 🚨 Ramin's mandatory question. `boolean`, never optional: "not asked" and "no" must not be one value. */
  parcelReturned: boolean
  note: string
  /** Only meaningful on `redraw`; the DB refuses it on any other verdict. */
  postageSun?: number
}

export async function adminRuleDispute(input: RuleDisputeInput): Promise<GateResult> {
  return gateAction('marketplace.rule_dispute', input)
}
