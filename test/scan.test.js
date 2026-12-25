'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const MOCK_REPORT = {
  target: { url: 'https://example.com/', origin: 'https://example.com', httpStatus: 200, redirects: 0 },
  scannedAt: '2026-11-20T00:00:00.000Z',
  score: 87,
  grade: 'B',
  summary: { checks: 16, issues: 7, critical: 0 },
  actions: [
    { id: 'sitemap_missing', title: 'No valid XML sitemap', severity: 'high', effort: '5 min', fix: 'Generate a sitemap.', category: 'indexability' },
  ],
  categories: {},
};

function invoke(handler, options) {
  options = options || {};
  return new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = options.method || 'POST';
    req.headers = options.headers || { 'content-type': 'application/json' };
    req.url = options.url || '/';
    req.query = options.query || {};

    const res = {
      statusCode: 200,
      headers: {},
      body: '',
      setHeader(name, value) { this.headers[name] = value; },
      writeHead(status, headers) {
        this.statusCode = status;
        if (headers) Object.assign(this.headers, headers);
      },
      write(chunk) { this.body += chunk == null ? '' : String(chunk); },
      end(chunk) {
        if (chunk != null) this.body += String(chunk);
        resolve({ status: this.statusCode, headers: this.headers, body: this.body });
      },
    };

    handler(req, res).catch((err) => {
      resolve({ status: 500, headers: res.headers, body: '', error: err });
    });

    process.nextTick(() => {
      if (options.body !== undefined) {
        req.emit('data', Buffer.from(JSON.stringify(options.body)));
      }
      req.emit('end');
    });
  });
}



test('preview scan response has the documented shape', () => {
  const { buildPreviewResponse } = require('../api/scan.js');
  const data = buildPreviewResponse(MOCK_REPORT);
  assert.equal(data.ok, true);
  assert.equal(data.preview, true);
  assert.equal(typeof data.score, 'number');
  assert.equal(typeof data.grade, 'string');
  assert.ok(Array.isArray(data.topIssues));
  assert.ok(data.topIssues.length <= 3);
  assert.ok(data.summary && typeof data.summary.checks === 'number');
  assert.ok(data.fixSnippet === null || (typeof data.fixSnippet.label === 'string' && typeof data.fixSnippet.code === 'string'));
  assert.equal(data.token, undefined);
});

test('per-IP rate limiting blocks the 7th preview scan', async () => {
  const handler = require('../api/scan.js');
  for (let i = 0; i < 6; i++) {
    const result = await invoke(handler, { body: { preview: true } });
    assert.notEqual(result.status, 429, `request ${i + 1} was rate limited unexpectedly`);
  }
  const blocked = await invoke(handler, { body: { preview: true } });
  assert.equal(blocked.status, 429);
  assert.ok(blocked.headers['retry-after']);
});

test('signed report tokens verify, reject tampering, and expire', () => {
  const { signToken, verifyToken } = require('../api/_lib.js');

  const payload = { score: 87, grade: 'B', expiresAt: Date.now() + 60000 };
  const token = signToken(payload);
  assert.deepEqual(verifyToken(token), payload);

  const tampered = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a');
  assert.throws(() => verifyToken(tampered), (err) => err.status === 400);

  const expiredToken = signToken({ score: 87, expiresAt: Date.now() - 1000 });
  assert.throws(() => verifyToken(expiredToken), (err) => err.status === 410 && err.code === 'report_expired');
});

test('generated pages expose canonical, social, structured, and analytics metadata', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  const index = read('index.html');
  assert.match(index, /<link rel="canonical" href="https:\/\/add-my-rank-seven\.vercel\.app\/">/);
  assert.match(index, /<meta property="og:image" content="https:\/\/add-my-rank-seven\.vercel\.app\/og-image\.png">/);
  assert.match(index, /"@type":"Organization"/);
  assert.match(index, /\/analytics\.js/);

  const deBoost = read('de/boost.html');
  assert.match(deBoost, /<link rel="canonical" href="https:\/\/add-my-rank-seven\.vercel\.app\/de\/boost">/);
  assert.match(deBoost, /<meta property="og:url" content="https:\/\/add-my-rank-seven\.vercel\.app\/de\/boost">/);
  assert.match(deBoost, /"@type":"Service"/);
  assert.match(deBoost, /"url":"https:\/\/add-my-rank-seven\.vercel\.app\/de\/boost"/);
  assert.doesNotMatch(deBoost, /Boost my rank — Add My Rank/);

  const report = read('report.html');
  assert.match(report, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(report, /\/analytics\.js/);

  assert.match(read('404.html'), /noindex/);
});

test('the engine fleet has one identity across registry, pages and checkout', () => {
  const registry = require('../engines.js');
  const { ALL_ENGINES } = require('../api/_lib.js');

  // The API validates against the registry's names, and reports use those names.
  assert.deepEqual(ALL_ENGINES, registry.allNames);
  assert.equal(new Set(registry.allNames).size, registry.allNames.length);
  assert.equal(new Set(registry.engines.map((e) => e.slug)).size, registry.engines.length);

  // Every slug a page group refers to resolves to a real engine.
  const grouped = Object.values(registry.groups).concat(Object.values(registry.boostTiers)).flat();
  for (const slug of grouped) assert.equal(registry.bySlug(slug).slug, slug);

  // The boost form submits canonical names only — no "Yahoo Japan" that checkout would drop.
  for (const file of ['boost.html', 'de/boost.html', 'pl/boost.html', 'fr/boost.html']) {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const submitted = [...html.matchAll(/data-engine="([^"]+)" class="eng\b/g)].map((m) => m[1]);
    assert.equal(submitted.length, 11, file + ' should offer 11 optional engines');
    for (const name of submitted) {
      assert.ok(ALL_ENGINES.includes(name), file + ' submits unknown engine: ' + name);
    }
  }

  // The landing page renders the same fleet and links each name to its engine page.
  const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const engine of registry.engines) {
    assert.ok(index.includes('href="/submit/' + engine.slug + '"'), 'index should link to ' + engine.slug);
  }
  assert.match(index, />Seznam<\/a> · <a [^>]*>Yahoo! JP<\/a> · <a [^>]*>Yahoo! TW<\/a>/);
  const deIndex = fs.readFileSync(path.join(ROOT, 'de/index.html'), 'utf8');
  assert.ok(deIndex.includes('href="/de/submit/yandex"'), 'de index should link to its localized engine page');
});

const GUIDES = [
  'is-my-site-indexed',
  'robots-txt-checker',
  'sitemap-checker',
  'why-is-my-site-not-showing-up-on-google',
];

test('sitemap lists every engine and guide page in every locale and excludes report pages', () => {
  const registry = require('../engines.js');
  const sitemap = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
  // index + boost in four languages, plus one page per engine and per guide.
  assert.equal((sitemap.match(/<url>/g) || []).length, (2 + registry.engines.length + GUIDES.length) * 4);
  assert.doesNotMatch(sitemap, /\/report/);
  for (const locale of ['', 'de/', 'pl/', 'fr/']) {
    for (const engine of registry.engines) {
      assert.ok(
        sitemap.includes('<loc>https://add-my-rank-seven.vercel.app/' + locale + 'submit/' + engine.slug + '</loc>'),
        'sitemap should list ' + locale + 'submit/' + engine.slug
      );
    }
    for (const slug of GUIDES) {
      assert.ok(
        sitemap.includes('<loc>https://add-my-rank-seven.vercel.app/' + locale + slug + '</loc>'),
        'sitemap should list ' + locale + slug
      );
    }
  }
});

test('guide pages answer a query and offer a free scan in every locale', () => {
  const copy = require('../guides-copy.js');
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const locales = [
    ['', '', 'en'],
    ['de/', '/de', 'de'],
    ['pl/', '/pl', 'pl'],
    ['fr/', '/fr', 'fr'],
  ];
  for (const [dir, prefix, lang] of locales) {
    for (const slug of GUIDES) {
      const file = dir + slug + '.html';
      const html = read(file);
      assert.ok(
        html.includes('<link rel="canonical" href="https://add-my-rank-seven.vercel.app' + prefix + '/' + slug + '">'),
        file + ' should carry its own canonical'
      );
      assert.match(html, /<meta name="robots" content="index,follow">/);
      const screeningHref = prefix ? prefix + '#screening' : '/#screening';
      assert.ok(html.includes('href="' + screeningHref + '"'), file + ' should link to the free scan');
      assert.equal((html.match(new RegExp('data-guide="' + slug + '"', 'g')) || []).length, 3, file + ' should tag all three scan buttons');
      for (const placement of ['nav', 'hero', 'bottom']) {
        assert.ok(html.includes('data-placement="' + placement + '"'), file + ' missing ' + placement + ' scan button tag');
      }
      assert.match(html, /"@type":"FAQPage"/, file + ' should expose FAQ structured data');
      assert.doesNotMatch(html, /__[A-Z]+__/, file + ' still has an unfilled placeholder');
      for (const part of ['h1', 'lede', 's1.p', 'list.i1', 'faq.a1']) {
        assert.ok(html.includes('data-i18n="guide.' + slug + '.' + part + '"'), file + ' missing ' + part);
      }
      const h1 = html.match(new RegExp('data-i18n="guide\\.' + slug + '\\.h1">([^<]+)<'))[1];
      assert.equal(h1, copy[lang]['guide.' + slug + '.h1'], file + ' h1 should be translated');
      assert.ok(h1 !== copy.en['guide.' + slug + '.h1'] || lang === 'en', file + ' h1 fell back to English');
      const title = html.match(/<title>([^<]+)<\/title>/)[1];
      assert.equal(title, copy[lang]['guide.' + slug + '.meta.title'], file + ' title should be translated');
    }
  }
  for (const slug of GUIDES) {
    const en = read(slug + '.html');
    for (const dir of ['de/', 'pl/', 'fr/']) {
      assert.notEqual(read(dir + slug + '.html'), en, dir + slug + ' should be localized');
    }
  }
  // The landing page links to every guide with a localized label, and loads
  // guides-copy.js before i18n.js so the browser keeps the translated heading
  // instead of replacing it with the raw key.
  for (const slug of GUIDES) {
    assert.ok(read('index.html').includes('href="/' + slug + '"'), 'index should link to ' + slug);
    assert.ok(read('de/index.html').includes('href="/de/' + slug + '"'), 'de index should link to ' + slug);
  }
  assert.match(read('fr/index.html'), /Guides gratuits/);
  for (const file of ['index.html', 'de/index.html', 'pl/index.html', 'fr/index.html']) {
    const html = read(file);
    const copyAt = html.search(/src="\/?guides-copy\.js"/);
    const i18nAt = html.search(/src="\/?i18n\.js"/);
    assert.ok(copyAt !== -1 && i18nAt !== -1 && copyAt < i18nAt, file + ' should load guides-copy.js before i18n.js');
  }
});

test('event endpoint accepts guide scan clicks with guide attribution', async () => {
  const handler = require('../api/event.js');
  const originalLog = console.log;
  const logged = [];
  console.log = (...args) => logged.push(args.join(' '));
  try {
    const res = await invoke(handler, {
      body: {
        event: 'guide_scan_click',
        props: { guide: 'robots-txt-checker', placement: 'hero', lang: 'de', email: 'not-allowed@example.com' },
      },
    });
    assert.equal(res.status, 204);
    const entry = JSON.parse(String(logged[0]).replace(/^funnel event /, ''));
    assert.equal(entry.event, 'guide_scan_click');
    assert.equal(entry.props.guide, 'robots-txt-checker');
    assert.equal(entry.props.placement, 'hero');
    assert.equal(entry.props.lang, 'de');
    assert.equal(entry.props.email, undefined);
    for (const slug of GUIDES) assert.ok(slug.length <= 40, slug + ' slug is too long for event props');
    const unknown = await invoke(handler, { body: { event: 'nope', props: {} } });
    assert.equal(unknown.status, 400);
  } finally {
    console.log = originalLog;
  }
});

test('every engine page exists per locale and leads to a prefilled boost', () => {
  const registry = require('../engines.js');
  const locales = [
    ['', '', 'US'],
    ['de/', '/de', 'DE'],
    ['pl/', '/pl', 'PL'],
    ['fr/', '/fr', 'FR'],
  ];
  for (const [dir, prefix, country] of locales) {
    for (const engine of registry.engines) {
      const file = dir + 'submit/' + engine.slug + '.html';
      const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
      assert.ok(
        html.includes('<link rel="canonical" href="https://add-my-rank-seven.vercel.app' + prefix + '/submit/' + engine.slug + '">'),
        file + ' should carry its own canonical'
      );
      assert.ok(html.includes('href="' + prefix + '/boost?country=' + country + '"'), file + ' should prefill the market');
      assert.doesNotMatch(html, /__[A-Z]+__/, file + ' still has an unfilled placeholder');
      assert.ok(
        html.includes('data-title-key="engine.meta.title.' + engine.slug + '"'),
        file + ' should carry its own title key'
      );
      const title = html.match(/<title>([^<]+)<\/title>/)[1];
      assert.ok(title.includes(engine.name), file + ' title should name the engine');
      assert.ok(!title.includes('{engine}') && !title.includes('engine.meta.title'), file + ' title should be resolved');
      const lede = html.match(new RegExp('data-i18n="engine\\.lede\\.' + engine.slug + '">([^<]+)<'));
      assert.ok(lede && lede[1].length > 60, file + ' should carry its own lede');
      assert.ok(!lede[1].includes('engine.lede.'), file + ' lede should be translated');
    }
  }
  // Localized pages use their own words, not the English fallback.
  assert.match(fs.readFileSync(path.join(ROOT, 'de/submit/yandex.html'), 'utf8'), /Website bei Yandex anmelden/);
  assert.match(fs.readFileSync(path.join(ROOT, 'fr/submit/startpage.html'), 'utf8'), /Soumission à Startpage/);
  assert.match(fs.readFileSync(path.join(ROOT, 'pl/submit/brave-search.html'), 'utf8'), /Zgłoś stronę do Brave Search/);
});

test('report email carries the signed link and escapes page data', () => {
  const { renderReportEmail } = require('../api/_email.js');
  const report = {
    target: { url: 'https://example.com/', origin: 'https://example.com' },
    score: 87,
    grade: 'B',
    summary: { issues: 7 },
    expiresAt: Date.parse('2026-12-24T00:00:00Z'),
    actions: [{ title: '<script>alert(1)</script>', fix: 'Add a sitemap.' }],
  };

  const message = renderReportEmail({ report, token: 'payload.sig', origin: 'https://add-my-rank-seven.vercel.app' });
  assert.match(message.subject, /example\.com/);
  assert.match(message.subject, /grade B/);
  assert.match(message.text, /https:\/\/add-my-rank-seven\.vercel\.app\/report\.html#t=payload\.sig/);
  assert.match(message.text, /works until 2026-12-24/);
  assert.match(message.html, /Open your full report/);
  assert.doesNotMatch(message.html, /<script>/);
  assert.match(message.html, /&lt;script&gt;/);
});

test('email delivery decision is idempotent and retries stale claims only', () => {
  const { emailDecision, CLAIM_TTL_MS } = require('../api/_fulfill.js');
  const now = Date.parse('2026-11-25T12:00:00Z');

  assert.deepEqual(emailDecision({ order_emailed_at: '2026-11-25T11:00:00Z' }, now), { action: 'skip', reason: 'already-emailed' });
  assert.equal(emailDecision({ order_email_status: 'sending', order_email_claimed_at: '2026-11-25T11:55:00Z' }, now).reason, 'in-flight');
  assert.equal(
    emailDecision({ order_email_status: 'sending', order_email_claimed_at: new Date(now - CLAIM_TTL_MS - 1000).toISOString() }, now).reason,
    'stale-claim',
  );
  assert.equal(emailDecision({ order_email_status: 'failed' }, now).reason, 'retry');
  assert.equal(emailDecision({}, now).reason, 'new');
});

test('deliverReportEmail emails a paid order exactly once', async () => {
  process.env.SMTP2GO_API_KEY = 'test-key-0000000000';
  process.env.EMAIL_FROM = 'Add My Rank <reports@example.com>';

  const { deliverReportEmail } = require('../api/_fulfill.js');
  const session = {
    id: 'cs_test_delivery',
    payment_status: 'paid',
    metadata: {
      site_url: 'https://example.com',
      email: 'buyer@example.com',
      country: 'US',
      language: 'English',
      medium: 'web',
      order_id: 'order-1',
    },
  };

  let sends = 0;
  const stamped = [];
  let fulfilled = 0;
  const deps = {
    retrieve: async () => session,
    buildReport: async () => MOCK_REPORT,
    sendEmail: async (message) => {
      sends += 1;
      assert.equal(message.to, 'buyer@example.com');
      return { id: 'em_1' };
    },
    stampSession: async (id, metadata) => {
      assert.equal(id, session.id);
      stamped.push(metadata);
      Object.assign(session.metadata, metadata);
    },
    markOrderFulfilled: async () => { fulfilled += 1; return { fulfilled: true }; },
    origin: 'https://add-my-rank-seven.vercel.app',
  };

  const first = await deliverReportEmail(session.id, deps);
  assert.equal(first.sent, true);
  assert.equal(sends, 1);
  assert.equal(fulfilled, 1);
  assert.ok(session.metadata.order_emailed_at);
  assert.equal(session.metadata.order_email_status, 'sent');
  assert.equal(session.metadata.order_email_id, 'em_1');
  assert.ok(stamped.some((m) => m.order_email_status === 'sending'), 'the send is claimed before it happens');

  const second = await deliverReportEmail(session.id, deps);
  assert.equal(second.sent, false);
  assert.equal(second.reason, 'already-emailed');
  assert.equal(sends, 1, 'a redelivered webhook must not email twice');
});

test('sendEmail posts to SMTP2GO and surfaces provider rejection', async () => {
  process.env.SMTP2GO_API_KEY = 'test-key-0000000000';
  process.env.EMAIL_FROM = 'Add My Rank <reports@example.com>';
  const { sendEmail } = require('../api/_email.js');

  let seen = null;
  const ok = await sendEmail(
    { to: 'buyer@example.com', subject: 's', text: 't', html: '<p>x</p>' },
    {
      fetch: async (url, init) => {
        seen = { url, init };
        return { ok: true, status: 200, json: async () => ({ data: { succeeded: 1, failed: 0, email_id: 'em_42' } }) };
      },
    },
  );
  assert.equal(ok.id, 'em_42');
  assert.equal(seen.url, 'https://api.smtp2go.com/v3/email/send');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.api_key, 'test-key-0000000000');
  assert.deepEqual(body.to, ['buyer@example.com']);
  assert.equal(body.sender, 'Add My Rank <reports@example.com>');
  assert.match(body.text_body, /^t$/);

  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      sendEmail({ to: 'buyer@example.com' }, {
        fetch: async () => ({ ok: false, status: 400, json: async () => ({ data: { error: 'bad key' } }) }),
      }),
      (err) => err.code === 'email_rejected',
    );
  } finally {
    console.error = originalError;
  }
});

test('report store keeps a generated token and reads it back', async () => {
  const { reportStore } = require('../api/_store.js');
  const { loadStoredReport, saveReport } = require('../api/_fulfill.js');
  const { signToken } = require('../api/_lib.js');

  const key = 'store-roundtrip:' + Date.now();
  assert.equal(await reportStore.get(key), null);
  await reportStore.set(key, 'value', 60);
  assert.equal(await reportStore.get(key), 'value');

  const token = signToken({ score: 91, grade: 'A', expiresAt: Date.now() + 60000 });
  await saveReport('cs_test_store_roundtrip', token);
  const stored = await loadStoredReport('cs_test_store_roundtrip');
  assert.equal(stored.token, token);
  assert.equal(stored.report.score, 91);

  assert.equal(await loadStoredReport('cs_test_store_empty'), null, 'an unknown order has no report');
  await saveReport('cs_test_store_corrupt', 'not-a-signed-token');
  assert.equal(await loadStoredReport('cs_test_store_corrupt'), null, 'a corrupt entry is ignored');
});

test('one scan per order: the return path reuses the report already generated', async () => {
  const { getOrCreateReport } = require('../api/_fulfill.js');
  const session = {
    id: 'cs_test_onescan',
    payment_status: 'paid',
    metadata: { site_url: 'https://example.com', email: 'buyer@example.com', country: 'US', language: 'English', medium: 'web' },
  };

  let scans = 0;
  const buildReport = async () => { scans += 1; return { ...MOCK_REPORT }; };

  const first = await getOrCreateReport(session, { buildReport });
  const second = await getOrCreateReport(session, { buildReport });

  assert.equal(scans, 1, 'the site must be crawled only once');
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(second.token, first.token, 'the buyer gets the token that was already minted');
  assert.equal(second.report.id, first.report.id);
});

test('emailing an order reuses its stored report instead of crawling again', async () => {
  process.env.SMTP2GO_API_KEY = 'test-key-0000000000';
  process.env.EMAIL_FROM = 'Add My Rank <reports@example.com>';
  const { getOrCreateReport, deliverReportEmail } = require('../api/_fulfill.js');

  const session = {
    id: 'cs_test_email_reuse',
    payment_status: 'paid',
    metadata: { site_url: 'https://example.com', email: 'buyer@example.com', country: 'US', language: 'English', medium: 'web' },
  };

  const built = await getOrCreateReport(session, { buildReport: async () => ({ ...MOCK_REPORT }) });

  let mailed = null;
  const delivery = await deliverReportEmail(session, {
    buildReport: async () => { throw new Error('must not rescan a stored order'); },
    sendEmail: async (message) => { mailed = message; return { id: 'em_reuse' }; },
    stampSession: async (id, metadata) => { Object.assign(session.metadata, metadata); },
    markOrderFulfilled: async () => ({ fulfilled: true }),
  });

  assert.equal(delivery.sent, true);
  assert.equal(delivery.reusedReport, true);
  assert.equal(delivery.reportId, built.report.id);
  assert.ok(mailed.text.includes('#t=' + built.token), 'the emailed link carries the stored token');
});

test('a non-2xx final response fails the scan instead of scoring the error page', async () => {
  const dns = require('node:dns').promises;
  const realLookup = dns.lookup;
  const realFetch = global.fetch;

  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  global.fetch = async () => new Response(
    '<!doctype html><html><head><title>404 Not Found</title></head><body>Not here</body></html>',
    { status: 404, headers: { 'content-type': 'text/html' } }
  );

  try {
    const { runScan } = require('../api/_lib.js');
    await assert.rejects(() => runScan('https://www.flightmonster.store/dummy-ticket/'), (err) => {
      assert.equal(err.name, 'ScanError');
      assert.equal(err.status, 422);
      assert.equal(err.code, 'target_http_error');
      assert.match(err.message, /HTTP 404 \(Not Found\)/);
      assert.match(err.message, /\/dummy-ticket\//);
      return true;
    });
  } finally {
    dns.lookup = realLookup;
    global.fetch = realFetch;
  }
});

test('robots.txt AI crawler access follows the specific group, then *', () => {
  const { parseRobots, aiCrawlerAccess } = require('../api/_lib.js');

  const robots = parseRobots([
    'User-agent: *', 'Allow: /', '',
    'User-agent: GPTBot', 'Disallow: /', '',
    'User-agent: ClaudeBot', 'Disallow: /private', '',
    'User-agent: PerplexityBot', 'Disallow: /', '',
  ].join('\n'));

  const access = aiCrawlerAccess(robots);
  const byAgent = Object.fromEntries(access.map((a) => [a.agent, a.allowed]));
  assert.equal(byAgent.GPTBot, false);
  assert.equal(byAgent.PerplexityBot, false);
  assert.equal(byAgent.ClaudeBot, true, 'a Disallow that does not cover the homepage must not count as blocked');
  assert.equal(byAgent['ChatGPT-User'], true, 'crawlers without their own group follow *');

  const allBlocked = parseRobots('User-agent: *\nDisallow: /\n');
  assert.ok(aiCrawlerAccess(allBlocked).every((a) => !a.allowed));
});

test('consecutive User-agent lines share one robots.txt group', () => {
  const { parseRobots, aiCrawlerAccess } = require('../api/_lib.js');

  const robots = parseRobots([
    'User-agent: GPTBot',
    'User-agent: ClaudeBot',
    'User-agent: PerplexityBot',
    'Disallow: /',
  ].join('\n'));

  assert.equal(robots.groups.length, 1, 'three User-agent lines before a rule are one group');
  assert.deepEqual(robots.groups[0].agents, ['gptbot', 'claudebot', 'perplexitybot']);

  const byAgent = Object.fromEntries(aiCrawlerAccess(robots).map((a) => [a.agent, a.allowed]));
  assert.equal(byAgent.GPTBot, false, 'the shared Disallow applies to the first agent too');
  assert.equal(byAgent.ClaudeBot, false);
  assert.equal(byAgent.PerplexityBot, false);
  assert.equal(byAgent['ChatGPT-User'], true, 'a crawler outside the group still follows *');

  // A User-agent line after a rule line still opens a separate group.
  const split = parseRobots([
    'User-agent: GPTBot', 'Disallow: /',
    'User-agent: ClaudeBot', 'Disallow: /private',
  ].join('\n'));
  assert.equal(split.groups.length, 2);
  assert.equal(aiCrawlerAccess(split)[0].allowed, false);
});

test('a scan reports robots.txt rules that block AI crawlers', async () => {
  const dns = require('node:dns').promises;
  const realLookup = dns.lookup;
  const realFetch = global.fetch;

  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const robotsText = [
    'User-agent: *', 'Allow: /', '',
    'User-agent: GPTBot', 'Disallow: /', '',
    'User-agent: ClaudeBot', 'Disallow: /', '',
  ].join('\n');

  global.fetch = async (url) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/robots.txt') {
      return new Response(robotsText, { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    if (pathname === '/sitemap.xml') {
      return new Response(
        '<?xml version="1.0" encoding="UTF-8"?><urlset><url><loc>https://example.com/</loc><lastmod>2026-11-01</lastmod></url></urlset>',
        { status: 200, headers: { 'content-type': 'application/xml' } }
      );
    }
    return new Response(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Example site home page</title>' +
      '<meta name="description" content="A description long enough to sit comfortably inside a search result snippet without being cut off.">' +
      '<link rel="canonical" href="https://example.com/"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '</head><body><h1>Hello</h1></body></html>',
      { status: 200, headers: { 'content-type': 'text/html' } }
    );
  };

  try {
    const { runScan } = require('../api/_lib.js');
    const report = await runScan('https://example.com/');
    const checks = report.checks.filter((f) => f.id === 'ai_crawlers');
    assert.equal(checks.length, 1, 'the report must carry exactly one AI crawler check');

    const check = checks[0];
    assert.equal(check.category, 'indexability');
    assert.equal(check.severity, 'medium', 'blocking some assistants is a fixable visibility issue, not a site-wide block');
    assert.match(check.title, /2 of 6 AI crawlers blocked/);
    assert.match(check.detail, /GPTBot/);
    assert.match(check.detail, /ClaudeBot/);
    assert.doesNotMatch(check.detail, /PerplexityBot/, 'allowed crawlers must not be reported as blocked');
  } finally {
    dns.lookup = realLookup;
    global.fetch = realFetch;
  }
});

test('IndexNow key file sits at the site root and matches the submit script', () => {
  const indexnow = require('../scripts/indexnow.js');
  const key = indexnow.KEY;
  assert.match(key, /^[a-f0-9]{32}$/);
  assert.equal(fs.readFileSync(path.join(ROOT, key + '.txt'), 'utf8').trim(), key);
  assert.equal(indexnow.KEY_LOCATION, 'https://' + indexnow.HOST + '/' + key + '.txt');
  const sitemap = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
  const urls = indexnow.sitemapUrls(sitemap);
  assert.equal(urls.length, 80);
  assert.ok(urls.every((u) => u.startsWith('https://' + indexnow.HOST + '/')), 'every URL belongs to the live host');
});

test('notifyIndexNow submits only this host sitemap URLs with the key', async () => {
  const { notifyIndexNow } = require('../api/indexnow.js');
  const { KEY, HOST, KEY_LOCATION, ENDPOINT } = require('../api/_indexnow.js');
  const calls = [];
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?><urlset>',
    '<url><loc>https://' + HOST + '/</loc></url>',
    '<url><loc>https://' + HOST + '/de/robots-txt-checker</loc></url>',
    '<url><loc>https://' + HOST + '/</loc></url>',
    '<url><loc>https://other.example/page</loc></url>',
    '</urlset>',
  ].join('');
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/sitemap.xml')) return new Response(xml, { status: 200 });
    return new Response('', { status: 202 });
  };

  const result = await notifyIndexNow({ base: 'https://' + HOST, fetchImpl });
  assert.equal(result.urlCount, 2);
  assert.equal(result.failures, 0);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /^https:\/\/add-my-rank-seven\.vercel\.app\/sitemap\.xml\?indexnow=\d+$/);
  assert.equal(calls[1].url, ENDPOINT);
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.host, HOST);
  assert.equal(body.key, KEY);
  assert.equal(body.keyLocation, KEY_LOCATION);
  assert.deepEqual(body.urlList, ['https://' + HOST + '/', 'https://' + HOST + '/de/robots-txt-checker']);
});

test('the indexnow route checks its token and cooldown', async () => {
  const handler = require('../api/indexnow.js');
  const saved = { token: process.env.INDEXNOW_TOKEN, origin: process.env.SITE_ORIGIN, fetch: global.fetch };
  const calls = [];
  try {
    process.env.INDEXNOW_TOKEN = 'test-indexnow-token';
    process.env.SITE_ORIGIN = 'https://add-my-rank-seven.vercel.app';
    global.fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('/sitemap.xml')) {
        return new Response('<urlset><url><loc>https://add-my-rank-seven.vercel.app/</loc></url></urlset>', { status: 200 });
      }
      return new Response('', { status: 202 });
    };

    const otherMethod = await invoke(handler, { method: 'PUT' });
    assert.equal(otherMethod.status, 405);

    const denied = await invoke(handler, { method: 'GET' });
    assert.equal(denied.status, 401);
    assert.equal(calls.length, 0, 'an unauthorised call must not reach IndexNow');

    const headers = { 'x-indexnow-token': 'test-indexnow-token' };
    const run = await invoke(handler, { method: 'GET', headers });
    assert.equal(run.status, 200);
    const body = JSON.parse(run.body);
    assert.equal(body.ok, true);
    assert.equal(body.urls, 1);
    assert.deepEqual(body.batches, [{ count: 1, status: 202, accepted: true }]);

    const again = await invoke(handler, { method: 'GET', headers });
    assert.equal(again.status, 429, 'a second call inside the cooldown must be refused');
  } finally {
    if (saved.token === undefined) delete process.env.INDEXNOW_TOKEN;
    else process.env.INDEXNOW_TOKEN = saved.token;
    if (saved.origin === undefined) delete process.env.SITE_ORIGIN;
    else process.env.SITE_ORIGIN = saved.origin;
    global.fetch = saved.fetch;
  }
});

test('deploy smoke check wants the homepage, sitemap and key file', async () => {
  const { smoke } = require('../scripts/deploy.js');
  const { HOST, KEY } = require('../api/_indexnow.js');
  const base = 'https://' + HOST;
  const good = async (url) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/') return new Response('<html>ok</html>', { status: 200 });
    if (pathname === '/sitemap.xml') return new Response('<urlset><url><loc>' + base + '/</loc></url></urlset>', { status: 200 });
    if (pathname === '/' + KEY + '.txt') return new Response(KEY + '\n', { status: 200 });
    return new Response('not found', { status: 404 });
  };

  await smoke(base, good, { attempts: 2, delayMs: 0 });

  for (const broken of [
    async (url) => (new URL(String(url)).pathname === '/' ? new Response('down', { status: 503 }) : good(url)),
    async (url) => (new URL(String(url)).pathname === '/sitemap.xml' ? new Response('<urlset></urlset>', { status: 200 }) : good(url)),
    async (url) => (new URL(String(url)).pathname === '/' + KEY + '.txt' ? new Response('wrong-key', { status: 200 }) : good(url)),
  ]) {
    await assert.rejects(() => smoke(base, broken, { attempts: 2, delayMs: 0 }), undefined, 'a broken live check must fail the deploy script');
  }
});

test('build-locales check passes', () => {
  const result = spawnSync(process.execPath, ['build-locales.js', '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || ''));
});
