-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- Games — give backgammon its card art.
--
-- `games.cover_image_url` has existed since the Phase 0 registry ("hub card + OG art") and has been
-- NULL ever since, so every surface fell back to the emoji. The hub cards now render it, and the
-- game's landing page uses it as both its hero and its link-preview image.
--
-- The file ships in the webapp (`webapp/public/game-art/backgammon.webp`), so a site-relative path is
-- correct here; the pages that need it absolute — only the OG/Twitter tags — prefix SITE_URL
-- themselves. It lives under `/game-art/` and NOT `/games/`, because `/games/{slug}` is a real route:
-- an asset that shares that prefix would be served by the dynamic route the day the file went
-- missing, and this stack answers a missing page with **200**, so the broken image would arrive as
-- HTML and look fine to every check that only reads the status code.
--
-- ⚠️ Guarded on IS NULL, not unconditional. Art is presentation and belongs to the admin panel once
-- someone sets it there; a migration replay must not quietly overwrite a picture a human chose. Same
-- posture as the Phase 0 seed, which refuses to touch status/stakes/rake on conflict.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════

UPDATE public.games
   SET cover_image_url = '/game-art/backgammon.webp'
 WHERE slug = 'backgammon'
   AND cover_image_url IS NULL;
