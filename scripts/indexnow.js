#!/usr/bin/env node
'use strict';

/**
 * Submit every URL in sitemap.xml to IndexNow (api.indexnow.org).
 *
 * Production deploys notify IndexNow automatically: `npm run deploy` calls
 * /api/indexnow once the new site is live. This script is the manual fallback
 * and the way to submit a custom list:
 *
 *   node scripts/indexnow.js               # submit URLs from the local sitemap.xml
 *   node scripts/indexnow.js --file sitemap-urls.txt
 *
 * IndexNow answers 200 (accepted) or 202 (accepted, key check still pending).
 * Anything else means the submission was refused.
 */

const fs = require('node:fs');
const path = require('node:path');
const { KEY, HOST, KEY_LOCATION, sitemapUrls, siteUrls, submitUrls } = require('../api/_indexnow.js');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  const keyFile = path.join(ROOT, KEY + '.txt');
  if (!fs.existsSync(keyFile) || fs.readFileSync(keyFile, 'utf8').trim() !== KEY) {
    throw new Error('Missing or mismatched key file: ' + KEY + '.txt');
  }

  const args = process.argv.slice(2);
  const fileAt = args.indexOf('--file');
  const source = fileAt !== -1 && args[fileAt + 1] ? args[fileAt + 1] : path.join(ROOT, 'sitemap.xml');
  const raw = fs.readFileSync(path.resolve(ROOT, source), 'utf8');
  let urls = siteUrls(raw);
  if (!urls.length) urls = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => {
    if (!l) return false;
    try {
      return new URL(l).host === HOST;
    } catch {
      return false;
    }
  });
  urls = [...new Set(urls)];
  if (!urls.length) throw new Error('No URLs for ' + HOST + ' found in ' + source);

  const { batches, failures } = await submitUrls(urls);
  for (const batch of batches) {
    console.log('IndexNow: ' + batch.count + ' URLs -> HTTP ' + batch.status + (batch.accepted ? ' (accepted)' : ' (refused)'));
    if (!batch.accepted && batch.detail) console.error(batch.detail);
  }
  process.exit(failures ? 1 : 0);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { KEY, HOST, KEY_LOCATION, sitemapUrls, siteUrls, submitUrls };
