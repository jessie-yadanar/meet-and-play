#!/usr/bin/env bash
# Rerun the score/leave tests with a uid that MATCHES the token (rules require it).
set -u
cd "$(dirname "$0")/.."
W="https://meet-and-play-relay.meet-and-play-relay.workers.dev"
KEY="AIzaSyC9cM7oq9l0TcK2WX_AiD7uf-s5S50xdVU"
curl -s -X POST "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$KEY" \
  -H "Content-Type: application/json" -d '{"returnSecureToken":true}' -o anon.tmp.json
T=$(node -e "console.log(JSON.parse(require('fs').readFileSync('anon.tmp.json','utf8')).idToken)")
U=$(node -e "console.log(JSON.parse(require('fs').readFileSync('anon.tmp.json','utf8')).localId)")
echo "uid=$U"
echo "-- PUT own user --"
curl -s --max-time 15 -X PUT -d '{"name":"_own","updatedAt":1,"score":5}' "$W/users/$U.json?auth=$T" -w " [%{http_code}]"; echo
echo "-- rpc/score delta -999 (expect floor at 0) --"
curl -s --max-time 15 -X POST -d "{\"auth\":\"$T\",\"uid\":\"$U\",\"delta\":-999}" -H "Content-Type: application/json" "$W/rpc/score"; echo
echo "-- rpc/score delta +7 --"
curl -s --max-time 15 -X POST -d "{\"auth\":\"$T\",\"uid\":\"$U\",\"delta\":7}" -H "Content-Type: application/json" "$W/rpc/score"; echo
echo "-- PATCH score=null (field delete) --"
curl -s --max-time 15 -X PATCH -d '{"score":null}' "$W/users/$U.json?auth=$T" -w " [%{http_code}]"; echo
echo "-- leave B on _TESTPID (should delete pair: ca was set earlier) --"
curl -s --max-time 15 -X POST -d "{\"auth\":\"$T\",\"pid\":\"_TESTPID\",\"side\":\"b\"}" -H "Content-Type: application/json" "$W/rpc/leave"; echo
echo "-- pair after (expect null) --"
curl -s --max-time 15 "$W/pairs/_TESTPID.json?auth=$T"; echo
echo "-- cleanup test user --"
curl -s --max-time 15 -X DELETE "$W/users/$U.json?auth=$T" -w " [%{http_code}]"; echo
rm -f anon.tmp.json
echo done
