#!/usr/bin/env bash
# One-shot verification of the Meet & Play relay worker.
# Usage: bash worker/test-worker.sh
set -u
W="https://meet-and-play-relay.meet-and-play-relay.workers.dev"
KEY="AIzaSyC9cM7oq9l0TcK2WX_AiD7uf-s5S50xdVU"

echo "== mint anon token =="
curl -s -X POST "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$KEY" \
  -H "Content-Type: application/json" -d '{"returnSecureToken":true}' -o anon.tmp.json
T=$(node -e "console.log(JSON.parse(require('fs').readFileSync('anon.tmp.json','utf8')).idToken||'')")
[ -z "$T" ] && { echo "FAILED to mint token"; cat anon.tmp.json; exit 1; }
echo "token ok (${#T} chars)"

echo; echo "== 1. GET /users.json (passthrough) =="
curl -s --max-time 15 "$W/users.json?auth=$T" | head -c 200; echo

echo; echo "== 2. PUT test user =="
curl -s --max-time 15 -X PUT -d '{"name":"_test","updatedAt":1}' "$W/users/_TESTID.json?auth=$T" -w " [%{http_code}]"; echo

echo; echo "== 3. PATCH score=5 =="
curl -s --max-time 15 -X PATCH -d '{"score":5}' "$W/users/_TESTID.json?auth=$T" -w " [%{http_code}]"; echo

echo; echo "== 4. PATCH score=null (field delete) =="
curl -s --max-time 15 -X PATCH -d '{"score":null}' "$W/users/_TESTID.json?auth=$T" -w " [%{http_code}]"; echo

echo; echo "== 5. bad auth rejected =="
curl -s --max-time 15 -X PUT -d '{"x":1}' "$W/users/_TESTID.json?auth=garbage" -w " [%{http_code}]"; echo

echo; echo "== 6. rpc/score delta -999 (floor at 0) =="
curl -s --max-time 15 -X POST -d "{\"auth\":\"$T\",\"uid\":\"_TESTID\",\"delta\":-999}" -H "Content-Type: application/json" "$W/rpc/score"; echo

echo; echo "== 7. rpc/push =="
curl -s --max-time 15 -X POST -d "{\"auth\":\"$T\",\"path\":\"/pairs/_TESTPID/moves\",\"data\":{\"f\":\"x\",\"o\":{\"t\":\"go\"},\"t\":1}}" -H "Content-Type: application/json" "$W/rpc/push"; echo

echo; echo "== 8. rpc/claimWin twice (once-only) =="
curl -s --max-time 15 -X PUT -d '{"a":"A","b":"B","phase":"playing","round":1,"gameId":"qd","seed":5}' "$W/pairs/_TESTPID.json?auth=$T" >/dev/null
curl -s --max-time 15 -X POST -d "{\"auth\":\"$T\",\"pid\":\"_TESTPID\",\"side\":\"a\"}" -H "Content-Type: application/json" "$W/rpc/claimWin"; echo
curl -s --max-time 15 -X POST -d "{\"auth\":\"$T\",\"pid\":\"_TESTPID\",\"side\":\"b\"}" -H "Content-Type: application/json" "$W/rpc/claimWin"; echo

echo; echo "== 9. rpc/leave A then B (second deletes) =="
curl -s --max-time 15 -X PUT -d '{"a":"A","b":"B","phase":"done","round":1,"gameId":"qd","seed":5}' "$W/pairs/_TESTPID.json?auth=$T" >/dev/null
curl -s --max-time 15 -X POST -d "{\"auth\":\"$T\",\"pid\":\"_TESTPID\",\"side\":\"a\"}" -H "Content-Type: application/json" "$W/rpc/leave"; echo
curl -s --max-time 15 -X POST -d "{\"auth\":\"$T\",\"pid\":\"_TESTPID\",\"side\":\"b\"}" -H "Content-Type: application/json" "$W/rpc/leave"; echo
echo -n "pair after leave: "; curl -s --max-time 15 "$W/pairs/_TESTPID.json?auth=$T"; echo

echo; echo "== 10. SSE stream (5s sample) =="
timeout 5 curl -sN --max-time 15 -H "Accept: text/event-stream" "$W/users.json?auth=$T&sse=true" | head -c 400; echo
echo "(expect an 'event: put' snapshot above)"

echo; echo "== 11. evil origin gets no ACAO =="
curl -sI --max-time 15 -H "Origin: https://evil.example" "$W/users.json?auth=$T" | grep -i "access-control" || echo "no ACAO header — correct"

echo; echo "== 12. cleanup =="
curl -s --max-time 15 -X DELETE "$W/users/_TESTID.json?auth=$T" >/dev/null
echo done
