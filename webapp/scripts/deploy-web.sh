#!/usr/bin/env bash
#
# Build the webapp and put it live WITHOUT serving 500s while it builds.
#
#   su - clover -c 'cd /home/clover/lottery-app/webapp && ./scripts/deploy-web.sh'
#
# ── 🩸 WHY THIS EXISTS (2026-08-07) ──────────────────────────────────────────────────────────────
# `next build` rewrites `.next` IN PLACE. The four `next start` workers serve from that same directory
# the whole time, so for the two-to-four minutes a build takes, the live site is reading a half-written
# directory: chunks referenced by already-served HTML have been deleted and not yet replaced.
#
# That is not theoretical. On 2026-08-07 a user signed in with Google during a deploy and got
# "This page couldn't load"; nginx recorded every 5xx of the day inside one three-minute window —
# `500` on /_next/static/chunks/*.js and `500` on /dashboard — and nothing outside it. Two different
# symptoms ("internal server error" and "This page couldn't load"), one cause: the build window.
# It had been reported before and treated as a stale browser tab. It was not.
#
# The fix is to never build into the directory being served. `next.config.ts` already honours
# NEXT_DIST_DIR, so the build goes somewhere else and the finished result is renamed into place. The
# window where `.next` is not a complete build shrinks from minutes to the gap between two renames.
#
# ⚠️ The swap and the reload are ONE step and live in this script together on purpose. A finished build
# with no reload is its own outage: the workers keep serving the old BUILD_ID's HTML while the chunks
# it names no longer exist. Doing them by hand is how they come apart.
set -euo pipefail

cd "$(dirname "$0")/.."
STAGE=".next-staging"
PREV=".next-previous"

echo "── building into $STAGE (the live .next is untouched) ──"
rm -rf "$STAGE"
NEXT_DIST_DIR="$STAGE" npx next build

# A build that failed part-way still leaves a directory behind. Swapping THAT in is exactly the outage
# this script exists to prevent, so the completion signals are checked rather than the exit code alone:
# BUILD_ID is written last, and prerender-manifest.json only exists once page generation finished.
[ -f "$STAGE/BUILD_ID" ]                 || { echo "✗ no BUILD_ID in $STAGE — refusing to swap"; exit 1; }
[ -f "$STAGE/prerender-manifest.json" ]  || { echo "✗ no prerender-manifest.json in $STAGE — refusing to swap"; exit 1; }
[ -d "$STAGE/static" ]                   || { echo "✗ no static/ in $STAGE — refusing to swap"; exit 1; }

NEW_ID="$(cat "$STAGE/BUILD_ID")"
OLD_ID="$(cat .next/BUILD_ID 2>/dev/null || echo none)"
echo "── swapping $OLD_ID → $NEW_ID ──"

# Two renames on one filesystem. Not a single atomic operation, but the exposure is the microseconds
# between them instead of the minutes a build takes, and the reload on the next line covers it.
rm -rf "$PREV"
[ -d .next ] && mv .next "$PREV"
mv "$STAGE" .next

echo "── reloading (rolling, zero-downtime) ──"
pm2 reload clover-web

echo "✓ live on $NEW_ID   (previous build kept at $PREV for rollback)"
