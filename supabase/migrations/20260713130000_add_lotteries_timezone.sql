-- Model B international timezone: each lottery carries the creator's canonical IANA timezone
-- (e.g. 'Asia/Tehran'). The authoritative draw instant stays UTC in ends_at / draw_scheduled_at
-- (both timestamptz); this column is DISPLAY metadata so every viewer sees the official
-- creator-zone draw time alongside their own local time. Nullable + additive: pre-existing rows
-- (null) simply fall back to viewer-local display, so this migration is backward-compatible and
-- touches no existing data.
alter table public.lotteries add column if not exists timezone text;

comment on column public.lotteries.timezone is
  'Creator''s canonical IANA timezone (e.g. Asia/Tehran) for displaying the draw time (Model B). Null => viewer-local fallback. The authoritative instant remains ends_at (timestamptz).';
