#!/usr/bin/env bash
# Redeploys the relay worker and reruns the verification matrix.
set -e
cd "$(dirname "$0")"
rm -f ../anon.tmp.json ../wrangler.jsonc
echo "== deleting accidental static worker 'meet-and-play' (if present) =="
npx wrangler delete --name meet-and-play --force || echo "(not found — already deleted)"
echo "== deploying relay =="
npx wrangler deploy
cd ..
bash worker/test-worker.sh
rm -f anon.tmp.json
