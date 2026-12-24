'use strict';

/**
 * Loads Vercel Web Analytics on public hosts and sends funnel click events
 * for the free scan buttons on the guide pages.
 *
 * Vercel serves /_vercel/insights/script.js once Web Analytics is enabled for
 * the project. Local previews stay untracked.
 */
(function () {
  var host = location.hostname;
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || /\.local$/i.test(host)) return;

  window.va = window.va || function () {
    (window.vaq = window.vaq || []).push(arguments);
  };

  var script = document.createElement('script');
  script.defer = true;
  script.src = '/_vercel/insights/script.js';
  document.head.appendChild(script);

  /**
   * Guide page free scan buttons carry data-guide and data-placement.
   * Send one funnel event per click so we can see which guide brings in scans.
   * The page navigates away at once, so sendBeacon is used when available.
   */
  document.addEventListener('click', function (event) {
    var target = event.target;
    var link = target && target.closest ? target.closest('a[data-guide]') : null;
    if (!link) return;
    var root = document.documentElement;
    var payload = JSON.stringify({
      event: 'guide_scan_click',
      props: {
        guide: link.getAttribute('data-guide') || '',
        placement: link.getAttribute('data-placement') || 'cta',
        lang: root.getAttribute('data-locale') || root.lang || 'en',
      },
    });
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/event', new Blob([payload], { type: 'application/json' }));
      } else {
        fetch('/api/event', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: payload,
          keepalive: true,
        }).catch(function () {});
      }
    } catch (_) {}
  });
})();
