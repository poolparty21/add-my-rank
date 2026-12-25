/**
 * GET|POST /api/indexnow
 *
 * Notify IndexNow (Bing and the other engines that use it) about every URL in
 * the live sitemap. Each production deploy calls this route right after the
 * new site is live — see scripts/deploy.js (npm run deploy). Engines still
 * decide themselves what to crawl and index.
 *
 * When INDEXNOW_TOKEN is set, the caller must send it as `x-indexnow-token`
 * or `?token=`. Without the env var the route stays open, with a short
 * in-instance cooldown so one caller cannot flood IndexNow.
 */

const crypto = require('node:crypto');
const { json } = require('./_lib.js');
const { HOST, siteUrls, submitUrls } = require('./_indexnow.js');

const COOLDOWN_MS = 5 * 60 * 1000;
let lastRunAt = 0;

function origin() {
  return String(process.env.SITE_ORIGIN || 'https://' + HOST).trim().replace(/\/+$/, '');
}

function tokenMatches(req, url) {
  const expected = String(process.env.INDEXNOW_TOKEN || '').trim();
  if (!expected) return true;
  const given = String(req.headers['x-indexnow-token'] || url.searchParams.get('token') || '').trim();
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Read the live sitemap and submit its URLs to IndexNow. */
async function notifyIndexNow({ base, fetchImpl = fetch } = {}) {
  const site = String(base || origin()).trim().replace(/\/+$/, '');
  const res = await fetchImpl(site + '/sitemap.xml?indexnow=' + Date.now(), {
    headers: { accept: 'application/xml, text/xml, */*' },
  });
  if (!res.ok) throw new Error('sitemap answered HTTP ' + res.status);
  const urls = siteUrls(await res.text());
  if (!urls.length) throw new Error('sitemap has no URLs for ' + HOST);
  const result = await submitUrls(urls, fetchImpl);
  return { urlCount: urls.length, ...result };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('allow', 'GET, POST');
    return json(res, 405, { ok: false, error: 'Use GET or POST.' });
  }
  const url = new URL(req.url || '/api/indexnow', 'https://placeholder.invalid');
  if (!tokenMatches(req, url)) {
    return json(res, 401, { ok: false, error: 'Not authorised.' });
  }
  const since = Date.now() - lastRunAt;
  if (since < COOLDOWN_MS) {
    res.setHeader('retry-after', String(Math.ceil((COOLDOWN_MS - since) / 1000)));
    return json(res, 429, { ok: false, error: 'IndexNow was notified a moment ago. Try again later.' });
  }
  lastRunAt = Date.now();
  try {
    const result = await notifyIndexNow();
    const ok = result.failures === 0;
    const batches = result.batches.map((b) => ({ count: b.count, status: b.status, accepted: b.accepted }));
    console.log('indexnow submit', JSON.stringify({ urls: result.urlCount, batches, ts: new Date().toISOString() }));
    return json(res, ok ? 200 : 502, { ok, host: HOST, urls: result.urlCount, batches });
  } catch (err) {
    lastRunAt = 0; // let the next call try again
    console.error('indexnow submit failed', err);
    return json(res, 502, {
      ok: false,
      error: 'IndexNow submission failed: ' + (err && err.message ? err.message : 'unknown error'),
    });
  }
};

module.exports.notifyIndexNow = notifyIndexNow;
