// Meet & Play RTDB relay — Cloudflare Worker.
//
// Myanmar ISPs block Firebase RTDB domains, so the browser cannot reach the
// Realtime Database directly. This worker relays RTDB REST traffic (including
// Server-Sent-Events streams) and adds a few RPC endpoints that reproduce
// SDK-only features (transactions, push keys). It holds NO privileged
// credentials: every upstream request carries the end-user's own Firebase ID
// token, so the RTDB security rules remain the sole authority.

const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...extra },
  });

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const h = allowed.includes(origin)
    ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
    : {};
  return {
    ...h,
    'Access-Control-Allow-Methods': 'GET, PUT, PATCH, DELETE, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
  };
}

const PATH_RE = new RegExp('^\\/[\\w\\-\\/$.\\,\\[\\]]*$');
const looksJwt = t => typeof t === 'string' && t.length > 100 && t.split('.').length === 3;
const looksKey = k => typeof k === 'string' && /^[\w-]{1,128}$/.test(k);

const up = (env, path, auth) =>
  `${env.RTDB_BASE}${path}${path.endsWith('.json') ? '' : '.json'}?auth=${encodeURIComponent(auth)}`;

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    try {
      const u = new URL(request.url);

      if (u.pathname.startsWith('/rpc/')) {
        const body = await request.json().catch(() => null);
        if (!body || !looksJwt(body.auth)) return json({ error: 'bad auth' }, 401, cors);
        const r = await rpc(env, u.pathname, body, cors);
        return r;
      }

      // Generic pass-through: /<path>.json?auth=…
      if (!u.pathname.endsWith('.json') || !PATH_RE.test(u.pathname) || u.pathname.includes('..'))
        return json({ error: 'bad path' }, 400, cors);
      const auth = u.searchParams.get('auth') || '';
      if (!looksJwt(auth)) return json({ error: 'bad auth' }, 401, cors);

      const target = up(env, u.pathname, auth);

      // EventSource cannot set headers, so streaming is requested via ?sse=true
      // (or an Accept header, for curl testing).
      if (request.method === 'GET' &&
          (u.searchParams.get('sse') === 'true' ||
           (request.headers.get('Accept') || '').includes('text/event-stream')))
        return sseProxy(target, cors);

      const init = { method: request.method, headers: { 'Content-Type': 'application/json' } };
      if (request.method !== 'GET' && request.method !== 'DELETE') {
        const body = await request.text();
        if (body.length > 1_000_000) return json({ error: 'too large' }, 413, cors);
        init.body = body;
      }
      const r = await fetch(target, init);
      return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json', ...cors } });
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500, cors);
    }
  },
};

// ---- SSE relay with injected keep-alive ------------------------------------
// RTDB's own keep-alive gap can approach Cloudflare's ~100 s idle timeout
// between bytes; injecting a comment ping guarantees liveness. Comments are
// ignored by EventSource.
async function sseProxy(target, baseHeaders) {
  const r = await fetch(target, { headers: { Accept: 'text/event-stream' } });
  if (!r.ok || !r.body)
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json', ...baseHeaders } });

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  (async () => {
    const reader = r.body.getReader();
    const ping = setInterval(() => {
      writer.write(enc.encode(': ka\n\n')).catch(() => clearInterval(ping));
    }, 15000);
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        await writer.write(value);
      }
    } catch {} finally {
      clearInterval(ping);
      try { await writer.close(); } catch {}
    }
  })();
  return new Response(readable, { status: 200, headers: { 'Content-Type': 'text/event-stream', ...baseHeaders } });
}

// ---- Conditional write (replaces SDK transactions) --------------------------
// Read current value + ETag, mutate, write back with if-match. On 412 (lost
// race) re-read and retry. mutate() returning undefined aborts (matches RTDB
// transaction abort); returning null deletes the whole node. If RTDB does not
// return an ETag, falls back to an unconditional write.
async function conditionalWrite(env, auth, path, mutate, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const g = await fetch(up(env, path, auth), { headers: { 'X-Firebase-ETag': 'true' } });
    if (!g.ok && g.status !== 404) throw new Error('upstream ' + g.status);
    const etag = g.headers.get('ETag');
    const cur = g.status === 404 ? null : await g.json().catch(() => null);
    let next;
    try { next = mutate(cur === undefined ? null : cur); } catch { return { aborted: true }; }
    if (next === undefined) return { aborted: true };
    const cond = etag ? { 'if-match': etag } : {};
    if (next === null) {
      const d = await fetch(up(env, path, auth), { method: 'DELETE', headers: cond });
      if (d.status === 412) continue;
      if (!d.ok) throw new Error('delete ' + d.status);
      return { deleted: true };
    }
    const p = await fetch(up(env, path, auth), {
      method: 'PUT',
      body: JSON.stringify(next),
      headers: { 'Content-Type': 'application/json', ...cond },
    });
    if (p.status === 412) continue;
    if (!p.ok) throw new Error('put ' + p.status);
    return { value: next };
  }
  throw new Error('contention');
}

// ---- RPC endpoints ----------------------------------------------------------
async function rpc(env, name, b, cors) {
  const { auth } = b;
  switch (name) {
    case '/rpc/score': {
      if (!looksKey(b.uid) || !Number.isFinite(b.delta)) return json({ error: 'bad args' }, 400, cors);
      const r = await conditionalWrite(env, auth, `/users/${b.uid}/score`,
        v => Math.max(0, (typeof v === 'number' ? v : 0) + b.delta));
      if (r.aborted) return json({ error: 'aborted' }, 409, cors);
      return json({ score: r.value }, 200, cors);
    }
    case '/rpc/claimWin': {
      if (!looksKey(b.pid) || !['a', 'b', 'tie'].includes(b.side)) return json({ error: 'bad args' }, 400, cors);
      const r = await conditionalWrite(env, auth, `/pairs/${b.pid}`, P => {
        if (!P || P.phase === 'done') return undefined; // already resolved
        return { ...P, phase: 'done', winner: b.side };
      });
      return json({ applied: !r.aborted && !r.deleted }, 200, cors);
    }
    case '/rpc/leave': {
      if (!looksKey(b.pid) || !['a', 'b'].includes(b.side)) return json({ error: 'bad args' }, 400, cors);
      const r = await conditionalWrite(env, auth, `/pairs/${b.pid}`, P => {
        if (!P) return undefined; // pair already gone
        const mine = b.side === 'a' ? 'ca' : 'cb';
        P[mine] = true;
        if (P[mine === 'ca' ? 'cb' : 'ca']) return null; // both acked -> delete node
        return P;
      });
      return json({ deleted: !!r.deleted }, 200, cors);
    }
    case '/rpc/push': {
      const path = typeof b.path === 'string' ? b.path : '';
      if (!PATH_RE.test(path) || path.includes('..') || !b.data) return json({ error: 'bad args' }, 400, cors);
      const r = await fetch(up(env, path + '.json', auth), {
        method: 'POST',
        body: JSON.stringify(b.data),
        headers: { 'Content-Type': 'application/json' },
      });
      if (!r.ok) throw new Error('push ' + r.status);
      const key = (await r.json()).name;
      return json({ key }, 200, cors);
    }
    default:
      return json({ error: 'unknown rpc' }, 404, cors);
  }
}
