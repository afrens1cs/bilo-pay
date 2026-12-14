// Cloudflare Worker: a stable public URL that forwards Safaricom (and other)
// callbacks to the backend. Set the ORIGIN_URL variable on the Worker to the
// backend's public base URL (e.g. a cloudflared tunnel), no trailing slash.
// Only /api/* and /health are forwarded; path, query (?token=...) and body
// are passed through unchanged.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/health') {
      return new Response('Not found', { status: 404 });
    }
    if (!env.ORIGIN_URL) {
      return new Response('ORIGIN_URL not configured', { status: 503 });
    }

    const target = env.ORIGIN_URL.replace(/\/+$/, '') + url.pathname + url.search;
    const headers = new Headers(request.headers);
    headers.delete('host');
    const clientIp = request.headers.get('cf-connecting-ip');
    if (clientIp) headers.set('x-forwarded-for', clientIp);

    try {
      return await fetch(target, {
        method: request.method,
        headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
        redirect: 'manual',
      });
    } catch (err) {
      // Safaricom does not retry STK callbacks; the backend's status polling
      // (querySTKStatus) is the fallback when this fails.
      return new Response('Upstream unreachable', { status: 502 });
    }
  },
};
