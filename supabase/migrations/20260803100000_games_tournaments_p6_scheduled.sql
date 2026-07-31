-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- MY CLOVER — Backgammon TOURNAMENTS, Phase 6: the SCHEDULED (deadline) type.
--
-- Type A (live) runs in one sitting: a round opens, every pairing gets a board immediately and five
-- minutes to take their seat. Type B spreads a 1024-player field over days — a creator picks a round
-- window of 12, 24 or 48 hours and each pairing plays inside it.
--
-- ── 🩸 THE DESIGN QUESTION THIS PHASE HANGS ON, AND WHY THE P0 COMMENT COULD NOT BE FOLLOWED ────
--
-- `game_tournament_matches.scheduled_at`'s P0 comment reads: "Scheduled (Type B): the pairing's
-- default start time inside the round window", and `window_ends_at`'s reads: "Scheduled (Type B):
-- the END OF THE ROUND WINDOW". Read literally that means: deal the board when the round opens, and
-- leave it dealt until the window shuts.
--
-- **That cannot ship.** A dealt board is `game_matches.status = 'matched'`, and `matched` is one of
-- GameMatchService's RunningStatuses — so it HOLDS BOTH PLAYERS' ONE SEAT, platform-wide. A 24-hour
-- round window would lock two people out of every table on this platform for a day, including the
-- casual games the one-seat rule already refuses them while a tournament round is due. Phase 3 drew
-- the line "the clock never runs against a player the server would not seat"; this is its twin —
-- **the platform does not hold a seat a player is not using.**
--
-- So Type B reads those two columns differently, and the difference is the whole phase:
--
--   scheduled_at   = the APPOINTMENT. Defaults to the round DEADLINE (round opened + window hours),
--                    and the two players may bring it FORWARD by mutual agreement — never back.
--   window_ends_at = the appointment + the presence window. Exactly the live type's meaning.
--
-- The board is therefore dealt AT the appointment and decided minutes later, and the engine's
-- seat/walkover steps need no knowledge of the type at all. Nothing holds a seat longer than a live
-- tournament already does, and the round window becomes what a deadline should be: time to agree a
-- time, with an automatic one if you do not.
--
-- (The P0 comments are left exactly as they are — an applied migration is never edited. The columns'
-- comments are re-stated at the bottom of this file, which is where the correction belongs.)
--
-- ── What this migration does ────────────────────────────────────────────────────────────────────
--   1. the operator knobs for Type B: the round-window allow-list, the scheduled capacity list, and
--      how far ahead a player is reminded
--   2. the mutual-agreement proposal, on the node
--   3. the once-only reminder stamp
--   4. re-stated column comments
--
-- Idempotent. The notification enum values live in a SEPARATE file — `alter type … add value` cannot
-- run in the same transaction as anything that uses it.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════


/* ═══════════════════════ 1. the operator knobs ═══════════════════════ */

do $$
declare
  cfg jsonb;
begin
  select value into cfg from public.platform_settings where key = 'games_settings';
  if cfg is null then
    raise notice 'games_settings is absent — Phase 6 settings not seeded';
    return;
  end if;

  if jsonb_typeof(cfg #> '{tournaments}') is distinct from 'object' then
    cfg = jsonb_set(cfg, '{tournaments}', '{}'::jsonb, true);
  end if;

  -- The round windows a creator may pick, in hours. An allow-list for the same reason every other
  -- term here is one: the window is a TERM OF THE EVENT — it decides how long somebody's buy-in is
  -- tied up and how quickly they must be available — and a client-supplied term is not a term.
  -- 12 / 24 / 48 is the range the plan approved: below 12 a "deadline" tournament is a live one with
  -- extra waiting, and above 48 a 10-round field takes over three weeks.
  if cfg #> '{tournaments,round_window_hours}' is null then
    cfg = jsonb_set(cfg, '{tournaments,round_window_hours}', '[12, 24, 48]'::jsonb, true);
  end if;

  -- Capacities for the SCHEDULED type, which is the one that actually reaches the schema's 1024
  -- ceiling. Kept separate from `capacities` (the live list) rather than widening it: a 512-player
  -- one-sitting tournament is not something this platform should offer, and a single list would
  -- offer it. Both lists are still validated as powers of two inside MinCapacity…MaxCapacity.
  if cfg #> '{tournaments,scheduled_capacities}' is null then
    cfg = jsonb_set(cfg, '{tournaments,scheduled_capacities}',
                    '[8, 16, 32, 64, 128, 256, 512, 1024]'::jsonb, true);
  end if;

  -- How long before the appointment both players are reminded. One hour: long enough to change
  -- plans, short enough to still be true. 🚨 This is the message that makes an automatic appointment
  -- fair — a player who agreed nothing is about to be put on a forfeit clock at a time they did not
  -- choose, and Phase 3 has already paid once for a window nobody was told about.
  if cfg #> '{tournaments,reminder_lead_minutes}' is null then
    cfg = jsonb_set(cfg, '{tournaments,reminder_lead_minutes}', '60'::jsonb, true);
  end if;

  update public.platform_settings set value = cfg, updated_at = now() where key = 'games_settings';
end $$;


/* ═══════════════════════ 2. the mutual-agreement proposal ═══════════════════════ */
--
-- One proposal at a time, on the node, because that is the thing being rescheduled. Two columns and
-- not a table: a proposal has no history worth keeping — it is superseded, accepted or it expires
-- with the round — and a table would invite one to outlive the node it points at.
--
-- `proposed_by` is one of the node's two players (asserted in the service under the row lock, where
-- player_a/player_b are readable). The CHECK below only pins the SHAPE: a proposal is a time and a
-- proposer, or it is neither. A half-written proposal would let "somebody proposed something" be
-- true with nobody to accept it.

alter table public.game_tournament_matches
  add column if not exists proposed_start_at timestamptz,
  add column if not exists proposed_by       uuid references public.users(id);

alter table public.game_tournament_matches
  drop constraint if exists game_tournament_matches_proposal_shape;
alter table public.game_tournament_matches
  add constraint game_tournament_matches_proposal_shape
  check ((proposed_start_at is null) = (proposed_by is null));


/* ═══════════════════════ 3. the once-only reminder stamp ═══════════════════════ */
--
-- The sweeper has no memory between ticks, so "have I already reminded these two?" has to be a fact
-- in the row. Without it a 10-second tick would send the same reminder 360 times an hour — and the
-- notification path deliberately swallows its own errors, so nothing downstream would complain.

alter table public.game_tournament_matches
  add column if not exists reminder_sent_at timestamptz;

-- The sweeper's reminder query: nodes whose appointment is inside the lead time and which have not
-- been reminded. Partial, because the reminded ones are exactly the rows it never wants again.
create index if not exists idx_game_tournament_matches_reminder
  on public.game_tournament_matches (scheduled_at)
  where reminder_sent_at is null and status = 'pending';


/* ═══════════════════════ 4. what the two schedule columns MEAN ═══════════════════════ */
--
-- Re-stated because Phase 6 changed the Type B reading — see this file's header for why the original
-- could not be implemented. The P0 migration itself is left untouched.

comment on column public.game_tournament_matches.scheduled_at is
  'When this pairing may be seated. Live (Type A): the moment its round opened — the same instant for every node in the round, so nobody''s clock starts before their opponent''s. Scheduled (Type B): the APPOINTMENT, defaulting to the round deadline (round opened + round_window_hours) and movable EARLIER by mutual agreement of the two players, never later. 🩸 Type B deliberately does NOT deal a board when the round opens: a dealt board is `matched`, which holds both players'' one seat platform-wide, and a 24-hour window would lock two people out of every table on this platform for a day.';

comment on column public.game_tournament_matches.window_ends_at is
  'When this pairing''s window shuts and an unplayed node becomes a walkover — decided by who was present, and by the provably-fair SEED when neither was. BOTH types: scheduled_at + games_settings.tournaments.presence_window_seconds. For Type B that is the appointment plus the presence window, not the end of the round window (the round deadline IS the default appointment, so nothing can be scheduled past it).';

comment on column public.game_tournament_matches.proposed_start_at is
  'Tournaments Phase 6, Type B only. An earlier appointment one player has offered the other. Accepting it moves scheduled_at (and window_ends_at with it) and clears both proposal columns; it can only ever move the match FORWARD, so agreeing can never buy anybody more time than the round window already gave them.';

comment on column public.game_tournament_matches.reminder_sent_at is
  'Tournaments Phase 6. When both players were reminded that their appointment is approaching. Once only — the sweeper has no memory between ticks, so without this stamp a 10-second tick would resend it every tick.';
