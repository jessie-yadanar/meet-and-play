#!/usr/bin/env bash
# Commit, push, and deploy to Vercel production.
set -e
cd "$(dirname "$0")"
git add -A
git commit -m "Route RTDB via Cloudflare Worker relay (works without VPN)" || echo "nothing to commit"
git push
npx vercel --prod --yes
