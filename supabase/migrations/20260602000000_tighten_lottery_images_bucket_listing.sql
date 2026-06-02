-- Remove broad public SELECT (listing) policy on the lottery-images bucket.
--
-- Security advisor: public_bucket_allows_listing
-- A public bucket with a broad SELECT policy on storage.objects lets clients
-- list every file in the bucket. Public bucket object URLs
-- (/storage/v1/object/public/...) bypass RLS, so direct image access still
-- works without this policy; dropping it only removes the LIST capability,
-- which the app does not rely on (covers use the {uid}/{lotteryId}.ext path).
--
-- Owner insert/update/delete policies remain unchanged.

drop policy if exists "lottery_images_public_read" on storage.objects;
