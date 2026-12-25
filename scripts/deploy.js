#!/usr/bin/env node
'use strict';

/**
 * Deploy production to Vercel, then notify IndexNow about the sitemap.
 *
 *   npm run deploy
 *
 * VERCEL_TOKEN and (optionally) INDEXNOW_TOKEN come from the environment or
 * from .env.local — neither file is committed or deployed. After the CLI
 * deploy succeeds, this checks the live homepage, sitemap.xml and IndexNow
 * key file, then calls https://<host>/api/indexnow, which submits every URL
 * in the new live sitemap.xml to IndexNow (Bing and the other engines).
 *
 * If the checks or the notification fail, the deploy is still live: fix the
 * cause, run `node scripts/indexnow.js` by hand, and check the site. Engines
 * decide themselves what to index.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { HOST, KEY } = require('../api/_indexnow.js');

const ROOT = path.resolve(__dirname, '..');

/** Minimal .env loader (KEY=VALUE, # comments, existing vars win). */
function loadEnvFile(name) {
  let text;
  try {
    text = fs.readFileSync(path.join(ROOT, name), 'utf8');
  } catch {
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (!(key in process.env)) process.env[key] = value;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function notify(site, headers) {
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      const res = await fetch(site + '/api/indexnow', { headers });
      const body = await res.json().catch(() => ({}));
      if (res.status === 404 || res.status === 429) {
        // The alias may still point at the previous deployment, which has no
        // /api/indexnow route yet. Wait for the switch and try again.
        lastError = new Error('HTTP ' + res.status + (body.error ? ' — ' + body.error : ''));
      } else if (!res.ok || !body.ok) {
        const detail = body.error || (body.batches || []).map((b) => 'HTTP ' + b.status).join(', ');
        throw new Error('HTTP ' + res.status + (detail ? ' — ' + detail : ''));
      } else {
        return body;
      }
    } catch (err) {
      if (err && /^HTTP /.test(err.message) && !/^HTTP (404|429)/.test(err.message)) throw err;
      lastError = err;
    }
    if (attempt < 5) await sleep(3000);
  }
  throw lastError || new Error('no answer from /api/indexnow');
}

/** Fetch one live path and let `verify` reject a bad body. */
async function probe(site, pathname, verify, fetchImpl = fetch) {
  const res = await fetchImpl(site + pathname, { headers: { accept: '*/*' } });
  if (res.status !== 200) throw new Error(pathname + ' answered HTTP ' + res.status);
  if (verify) verify(await res.text());
}

/**
 * Check that the alias serves the new deployment: the homepage, a sitemap
 * with this host's URLs, and the IndexNow key file. The alias can lag behind
 * the deploy, so it retries a few times before it gives up.
 */
async function smoke(site, fetchImpl = fetch, { attempts = 5, delayMs = 3000 } = {}) {
  const checks = [
    ['/', null],
    ['/sitemap.xml', (body) => {
      if (!/<urlset[\s>]/i.test(body) || !body.includes('https://' + HOST + '/')) {
        throw new Error('/sitemap.xml has no URLs for ' + HOST);
      }
    }],
    ['/' + KEY + '.txt', (body) => {
      if (body.trim() !== KEY) throw new Error('/' + KEY + '.txt does not match the IndexNow key');
    }],
  ];
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      for (const [pathname, verify] of checks) await probe(site, pathname, verify, fetchImpl);
      return;
    } catch (err) {
      lastError = err;
      if (attempt < attempts && delayMs > 0) await sleep(delayMs);
    }
  }
  throw lastError || new Error('smoke check failed');
}

async function main() {
  loadEnvFile('.env.local');
  loadEnvFile('.env');

  const token = String(process.env.VERCEL_TOKEN || '').trim();
  if (!token) throw new Error('VERCEL_TOKEN is not set. Put it in .env.local or the environment.');
  const scope = String(process.env.VERCEL_SCOPE || 'lexus-projects').trim();

  const env = { ...process.env, NODE_OPTIONS: '--dns-result-order=ipv4first' };
  const deploy = spawnSync('vercel', ['deploy', '--prod', '--yes', '--token=' + token, '--scope=' + scope], {
    cwd: ROOT,
    env,
    shell: true,
    stdio: 'inherit',
  });
  if (deploy.status !== 0) {
    throw new Error('vercel deploy failed (exit ' + deploy.status + '). IndexNow was not notified.');
  }

  const site = String(process.env.SITE_ORIGIN || 'https://' + HOST).trim().replace(/\/+$/, '');
  try {
    await smoke(site);
    console.log('Smoke: homepage, sitemap and IndexNow key file answered 200.');
  } catch (err) {
    console.error('Smoke check failed after a successful deploy: ' + err.message);
    console.error('Check ' + site + '/ by hand. IndexNow was not notified.');
    process.exit(1);
  }
  const headers = {};
  if (process.env.INDEXNOW_TOKEN) headers['x-indexnow-token'] = String(process.env.INDEXNOW_TOKEN).trim();
  try {
    const body = await notify(site, headers);
    console.log('IndexNow: ' + body.urls + ' sitemap URLs submitted (' + (body.batches || []).map((b) => 'HTTP ' + b.status).join(', ') + ').');
  } catch (err) {
    console.error('IndexNow notification failed after a successful deploy: ' + err.message);
    console.error('Run `node scripts/indexnow.js` to submit the sitemap by hand.');
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { probe, smoke, notify };
