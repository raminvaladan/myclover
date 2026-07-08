-- Phase 6 (Live Glass Draw) — snapshot the resolved draw settings at SEAL time.
-- ADDITIVE + idempotent. A single nullable jsonb column; nothing else changes.
--
-- Why: the draw knobs (points boost, half-boost, whale cap, countdown) live in
-- platform_settings.draw_settings and are read LIVE at seal. Phase 6 lets an admin retune them.
-- Without a snapshot, the public verifier would recompute an OLDER draw's weighted line with the
-- NEW knobs → its line-integrity / participants_hash checks would fail even though the outcome is
-- still provable. Snapshotting the exact settings blob that shaped THIS draw keeps every past
-- verification green after a retune. SealAsync writes it; the verify endpoint prefers it over the
-- live settings (falling back to live for pre-Phase-6 sealed draws, whose snapshot is null).
--
-- The core proofs (commitment, master seed, winners-drawn-from-the-frozen-line) are already
-- settings-independent, so the outcome stays provable regardless — this only pins the knobs used
-- to rebuild the frozen line.
alter table public.lotteries
  add column if not exists draw_settings_snapshot jsonb;

comment on column public.lotteries.draw_settings_snapshot is
  'Resolved draw_settings blob captured at seal time (Phase 6). The public verifier uses this to '
  'recompute the frozen weighted line with the SAME knobs the draw used, so retuning the live '
  'settings never breaks an older draw''s verification. Null for pre-Phase-6 sealed draws.';
