-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- Games — the card icon becomes artwork instead of an emoji.
--
-- `games.icon` was seeded in Phase 0 as the emoji '🎲' and rendered as text. Ramin supplied a proper
-- illustration, so the column now holds a site-relative path (`webapp/public/icons/dice2.png`) and
-- `GameCard` paints an <img> when the value starts with a slash, falling back to emoji text
-- otherwise. Same column either way — a future game can be seeded with an emoji and given real art
-- later without a code change.
--
-- ⚠️ Guarded to the emoji we seeded, not unconditional: if a human has since chosen a different icon
-- in the admin panel, a migration replay must not overwrite it. Same posture as the cover-art
-- migration (20260727200000) and the Phase 0 seed, which refuse to touch what someone set by hand.
--
-- Note the page-header dice (the green tiles on /play and /play/backgammon) are a DIFFERENT asset:
-- `/icons/dice.png`, pure-black line art, painted through a CSS mask so it takes the tile's gold.
-- That one is page chrome, not registry data, so it is not in this table.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════

UPDATE public.games
   SET icon = '/icons/dice2.png'
 WHERE slug = 'backgammon'
   AND icon = '🎲';
