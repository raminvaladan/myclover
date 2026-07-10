-- Creator Access — admin-authored media kit (caption override + downloadable asset bundle).
--
-- Two things the /become-creator media-kit card renders can now be edited from /admin/creators
-- instead of being frozen in the i18n bundle + the repo's public/ folder:
--
--   1. caption_template — the "Ready-to-post caption" text. Placeholders {code} and {site} are
--      substituted client-side. Empty string ⇒ the page falls back to the LOCALIZED default
--      (messages/*.json → creatorAccess.mediaKit.captionText), so clearing it restores per-language
--      copy. A non-empty override is one text for every locale, by design.
--   2. asset_* — an optional ZIP the admin uploads (logos, banners, sample videos). Surfaced as a
--      "Download media kit" button under "Before you submit". null ⇒ the button is hidden.
--
-- Storage: public bucket `creator-media-kit`, written ONLY server-side with the service role by
-- POST /api/admin/creator-media-kit (capability `creators.config`), always at the fixed path
-- kit/media-kit.zip so re-uploads overwrite and never orphan blobs. Public read = intentional:
-- applicants must be able to download it, and the content is promo material.
--
-- 50 MB cap: Supabase enforces min(bucket.file_size_limit, project global limit); the project
-- global limit is 50 MB, so raising the bucket value alone would not buy more headroom.
--
-- Idempotent. Applied to the remote project via the Supabase MCP; tracked here for git parity.
-- See .lotto_context.md — Creator Access initiative.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'creator-media-kit',
  'creator-media-kit',
  true,
  52428800, -- 50 MB
  array['application/zip', 'application/x-zip-compressed', 'application/octet-stream']
)
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Policy blob read by GET /api/creator-media-kit and written by the `creator.save_media_kit`
-- registry action. Seeded empty ⇒ localized caption, no asset (today's behaviour, unchanged).
insert into platform_settings (key, value)
values (
  'creator_media_kit',
  jsonb_build_object(
    'caption_template', '',
    'asset_url', null,
    'asset_name', null,
    'asset_size', null,
    'asset_updated_at', null
  )
)
on conflict (key) do nothing;
