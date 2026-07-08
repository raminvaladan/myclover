-- Phase 3 (Live Glass Draw) — stream the paced draw-SHOW events over Supabase Realtime so viewers watch
-- each place resolve live, and late joiners / replays read the persisted rows. Public SELECT on
-- lottery_draw_events is already granted (Phase 1 RLS). Here we add the table to the realtime publication
-- (guarded + idempotent, mirroring admin_alerts / admin_action_requests).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'lottery_draw_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.lottery_draw_events;
  END IF;
END $$;
