/**
 * Cloudflare Worker — Yahoo Finance 차트 API 전용 CORS 프록시
 *
 * 배포: Cloudflare 대시보드 → Workers & Pages → my-yahoo-proxy → Edit code
 *       → 이 파일 내용을 전부 붙여넣고 Deploy
 * 호출: https://<워커주소>/?url=<encodeURIComponent(Yahoo 차트 API URL)>
 *
 * 보안: 허용된 출처(ALLOWED_ORIGINS)에서만 응답하고, Yahoo 차트 API 이외의 주소는 거절(오픈 프록시 악용 방지)
 */
const ALLOWED_ORIGINS = [
  'https://quant-lab-99.github.io',
  'http://localhost:8000',
  'http://localhost:8765',
  'http://127.0.0.1:8000',
  'http://127.0.0.1:8765'
];
const ALLOWED_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const ALLOWED_PATH = /^\/v8\/finance\/chart\/[A-Za-z0-9._^=%-]+$/;
const ALLOWED_EVENTS = new Set(['div,split', 'div', 'split']);
const CACHE_SECONDS = 1800; // 30분 캐시 (Yahoo 요청 수 절감)
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 120; // 격리(isolate) 단위 분당 캐시 미스 상한 (전역 제한은 Cloudflare WAF 권장)
const rateBuckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  if (rateBuckets.size > 256) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now >= v.resetAt) rateBuckets.delete(k);
    }
  }
  const b = rateBuckets.get(ip);
  if (!b || now >= b.resetAt) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (b.count >= RATE_LIMIT_MAX) return false;
  b.count++;
  return true;
}

function canonicalizeUpstream(rawUrl) {
  const u = new URL(rawUrl);
  if (u.protocol !== 'https:' || u.username || u.password) return { error: 'target_not_allowed', status: 403 };
  if (!ALLOWED_HOSTS.includes(u.hostname) || !ALLOWED_PATH.test(u.pathname) || /%2f|%5c/i.test(u.pathname)) {
    return { error: 'target_not_allowed', status: 403 };
  }
  const out = new URL(`https://${u.hostname}${u.pathname}`);
  const params = [];
  const p1 = u.searchParams.get('period1');
  if (p1 !== null) {
    if (!/^\d{1,12}$/.test(p1)) return { error: 'bad_query_param', status: 400 };
    params.push(['period1', p1]);
  }
  const p2 = u.searchParams.get('period2');
  if (p2 !== null) {
    if (!/^\d{1,12}$/.test(p2)) return { error: 'bad_query_param', status: 400 };
    params.push(['period2', p2]);
  }
  const interval = u.searchParams.get('interval');
  if (interval !== null) {
    if (interval !== '1d') return { error: 'bad_query_param', status: 400 };
    params.push(['interval', interval]);
  }
  const events = u.searchParams.get('events');
  if (events !== null) {
    if (!ALLOWED_EVENTS.has(events)) return { error: 'bad_query_param', status: 400 };
    params.push(['events', events]);
  }
  params.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [k, v] of params) out.searchParams.set(k, v);
  return { url: out };
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function reply(status, body, origin, extra = {}) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', ...extra };
  if (origin) Object.assign(headers, corsHeaders(origin));
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : null;

    if (request.method === 'OPTIONS') {
      return allowedOrigin ? new Response(null, { status: 204, headers: corsHeaders(allowedOrigin) }) : new Response(null, { status: 403 });
    }
    if (request.method !== 'GET') return reply(405, { error: 'method_not_allowed' }, allowedOrigin);
    // 브라우저 CORS 정책 적용 및 Origin 헤더 누락 요청 거절 (헤더 위조 방어는 Cloudflare WAF Rate Limiting 규칙 병행 권장)
    if (!allowedOrigin) return reply(403, { error: 'origin_not_allowed' }, null);

    const target = new URL(request.url).searchParams.get('url');
    if (!target) return reply(400, { error: 'bad_url' }, allowedOrigin);
    let canon;
    try { canon = canonicalizeUpstream(target); } catch { return reply(400, { error: 'bad_url' }, allowedOrigin); }
    if (canon.error) return reply(canon.status, { error: canon.error }, allowedOrigin);
    const upstream = canon.url;

    const cache = caches.default;
    const cacheKey = new Request(upstream.toString(), { method: 'GET' });
    let res = await cache.match(cacheKey);
    if (!res) {
      const clientIp = request.headers.get('CF-Connecting-IP') || 'anon';
      if (!checkRateLimit(clientIp)) {
        return reply(429, { error: 'rate_limit_exceeded' }, allowedOrigin, { 'Retry-After': '60', 'Cache-Control': 'no-store' });
      }
      let up;
      try {
        up = await fetch(upstream.toString(), {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; quant-lab-proxy/1.0)', 'Accept': 'application/json' },
          // 성공 응답만 캐시 — cacheTtl 하나로 묶으면 Yahoo 의 일시 오류(429·5xx)까지 30분 동안 같은 답으로 돌려줄 수 있다
          cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': CACHE_SECONDS, '300-599': 0 } }
        });
      } catch {
        return reply(502, { error: 'upstream_fetch_failed' }, allowedOrigin, { 'Cache-Control': 'no-store' });
      }
      const body = await up.text();
      res = new Response(body, {
        status: up.status,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': up.ok ? `public, max-age=${CACHE_SECONDS}` : 'no-store'
        }
      });
      if (up.ok) ctx.waitUntil(cache.put(cacheKey, res.clone()));
    }
    const out = new Response(res.body, res);
    if (allowedOrigin) Object.entries(corsHeaders(allowedOrigin)).forEach(([k, v]) => out.headers.set(k, v));
    return out;
  }
};
