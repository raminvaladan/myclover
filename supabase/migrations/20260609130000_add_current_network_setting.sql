-- MY CLOVER — global TRON network mode (testnet 'nile' vs 'mainnet').
-- Single source of truth read by the webapp (display + stats) and, later, the Go
-- wallet service (on restart). Defaults to 'nile' so nothing changes until an admin
-- deliberately flips it on /admin/network.
INSERT INTO public.platform_settings (key, value, updated_at)
VALUES ('current_network', to_jsonb('nile'::text), now())
ON CONFLICT (key) DO NOTHING;
