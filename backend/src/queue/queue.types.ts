// Job types that flow over the on-chain queue (Phase 3). Every job carries a `type`
// the worker uses to find the right handler. Later phases add their own types here.
export const JobType = {
  HEALTHCHECK: 'healthcheck',
  // Phase 3b →  DRAW_EXECUTE: 'draw_execute',
  // Phase 3c →  TICKET_PAYMENT: 'ticket_payment',
  // Phase 3d →  SUBSCRIPTION_PAYMENT: 'subscription_payment',
} as const

export type JobType = (typeof JobType)[keyof typeof JobType]

// Body of a queued job: a discriminating `type` plus arbitrary payload fields.
export interface QueueJob {
  type: string
  [key: string]: unknown
}

// A message as read back from pgmq (shape of the queue_read RPC rows).
export interface QueueMessage {
  msg_id: number
  read_ct: number
  enqueued_at: string
  vt: string
  message: QueueJob
}

// A handler processes one job type. It MUST be idempotent: delivery is at-least-once
// (a worker may see a job again after a crash, or after the visibility timeout lapses
// on a long job), so a handler must detect prior completion before any irreversible
// on-chain effect — never move money twice.
export type JobHandler = (job: QueueJob, msg: QueueMessage) => Promise<void>
