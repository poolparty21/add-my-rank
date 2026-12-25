'use strict';

/**
 * IndexNow settings shared by the API route (api/indexnow.js) and the local
 * submit script (scripts/indexnow.js).
 *
 * The key is public by design: it is published at the site root as
 * /<key>.txt so search engines can confirm this site owns the submission.
 */

const KEY = 'd0601f6a11125ca71d30a19ad4bb98a2';
const HOST = 'add-my-rank-seven.vercel.app';
const KEY_LOCATION = 'https://' + HOST + '/' + KEY + '.txt';
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const BATCH_SIZE = 10000; // IndexNow limit per request

/** Every <loc> URL in a sitemap, in document order. */
function sitemapUrls(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((m) => m[1].trim());
}

/** URLs from a sitemap that belong to this host, deduplicated, in order. */
function siteUrls(xml) {
  const urls = [];
  for (const url of sitemapUrls(xml)) {
    try {
      if (new URL(url).host !== HOST) continue;
    } catch {
      continue;
    }
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

/**
 * POST URLs to IndexNow in batches. IndexNow answers 200 (accepted) or
 * 202 (accepted, key check still pending); anything else means refused.
 * Returns { batches, failures } — never throws for an HTTP refusal.
 */
async function submitUrls(urls, fetchImpl = fetch) {
  const batches = [];
  for (let i = 0; i < urls.length; i += BATCH_SIZE) {
    const batch = urls.slice(i, i + BATCH_SIZE);
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: HOST, key: KEY, keyLocation: KEY_LOCATION, urlList: batch }),
    });
    const accepted = res.status === 200 || res.status === 202;
    let detail = '';
    if (!accepted) detail = await res.text().catch(() => '');
    batches.push({ count: batch.length, status: res.status, accepted, detail: String(detail).slice(0, 300) });
  }
  return { batches, failures: batches.filter((b) => !b.accepted).length };
}

module.exports = { KEY, HOST, KEY_LOCATION, ENDPOINT, BATCH_SIZE, sitemapUrls, siteUrls, submitUrls };
