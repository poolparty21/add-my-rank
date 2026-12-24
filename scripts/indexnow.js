#!/usr/bin/env node
'use strict';

/**
 * Submit every URL in sitemap.xml to IndexNow (api.indexnow.org).
 *
 * The key is public by design: it is published at the site root as
 * /<key>.txt so search engines can confirm this site owns the submission.
 *
 *   node scripts/indexnow.js               # submit URLs from the local sitemap.xml
 *   node scripts/indexnow.js --file sitemap-urls.txt
 *
 * IndexNow answers 200 (accepted) or 202 (accepted, key check still pending).
 * Anything else means the submission was refused.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const KEY = 'd0601f6a11125ca71d30a19ad4bb98a2';
const HOST = 'add-my-rank-seven.vercel.app';
const KEY_LOCATION = 'https://' + HOST + '/' + KEY + '.txt';
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const BATCH_SIZE = 10000; // IndexNow limit per request

function sitemapUrls(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((m) => m[1].trim());
}

async function submit(urls) {
  let failures = 0;
  for (let i = 0; i < urls.length; i += BATCH_SIZE) {
    const batch = urls.slice(i, i + BATCH_SIZE);
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: HOST, key: KEY, keyLocation: KEY_LOCATION, urlList: batch }),
    });
    const ok = res.status === 200 || res.status === 202;
    if (!ok) failures += 1;
    console.log('IndexNow: ' + batch.length + ' URLs -> HTTP ' + res.status + (ok ? ' (accepted)' : ' (refused)'));
    if (!ok) {
      const text = await res.text().catch(() => '');
      if (text) console.error(text.slice(0, 500));
    }
  }
  return failures;
}

async function main() {
  const keyFile = path.join(ROOT, KEY + '.txt');
  if (!fs.existsSync(keyFile) || fs.readFileSync(keyFile, 'utf8').trim() !== KEY) {
    throw new Error('Missing or mismatched key file: ' + KEY + '.txt');
  }

  const args = process.argv.slice(2);
  const fileAt = args.indexOf('--file');
  const source = fileAt !== -1 && args[fileAt + 1] ? args[fileAt + 1] : path.join(ROOT, 'sitemap.xml');
  const raw = fs.readFileSync(path.resolve(ROOT, source), 'utf8');
  let urls = sitemapUrls(raw);
  if (!urls.length) urls = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  urls = [...new Set(urls)].filter((u) => {
    try {
      return new URL(u).host === HOST;
    } catch {
      return false;
    }
  });
  if (!urls.length) throw new Error('No URLs for ' + HOST + ' found in ' + source);

  const failures = await submit(urls);
  process.exit(failures ? 1 : 0);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { KEY, HOST, KEY_LOCATION, sitemapUrls };
