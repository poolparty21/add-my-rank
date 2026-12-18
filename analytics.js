'use strict';

/**
 * Loads Vercel Web Analytics on public hosts.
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
})();
