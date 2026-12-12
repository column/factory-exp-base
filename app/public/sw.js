// Factory's service worker. It exists only to keep the internal apps portal
// from injecting its nav bar, the way the wiki app avoids it.
//
// UNSUPPORTED: this relies on proxy behavior, not a supported switch. The
// internalapps proxy injects the nav only into requests sent with
// `Sec-Fetch-Mode: navigate`. A navigation this worker re-fetches goes out as
// a plain same-origin fetch, so the proxy leaves it alone. If the proxy
// changes, the nav comes back; nothing else should break. The supported fix
// is the app's `hide_navbar` owner setting (see PR #58).
//
// It caches nothing: no Cache Storage, no precache, no offline mode.
//
// Kill switches (app/README.md, Install): `?sw=off` on any page unregisters
// it for that browser; setting VERSION to 'off' in a deploy unregisters it
// everywhere on the next update check and reloads open windows.
const VERSION = '1';

// The fetch init for a request, or null to leave the request alone. Only GET
// navigations are re-fetched: a POST navigation would lose its body.
//
// redirect: 'manual' turns a redirect (an expired session's 302 to SSO,
// cross-origin included) into an opaqueredirect response. A navigation
// request's own redirect mode is manual (HTML, "create navigation params by
// fetching"), so the fetch spec accepts that response from respondWith and
// the browser follows the redirect itself.
function navigationInit(request) {
  if (VERSION === 'off') return null;
  if (request.mode !== 'navigate' || request.method !== 'GET') return null;
  return { credentials: 'include', redirect: 'manual' };
}

if (typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope) {
  self.addEventListener('install', () => {
    self.skipWaiting();
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      (async () => {
        await self.clients.claim();
        if (VERSION !== 'off') return;
        await self.registration.unregister();
        const windows = await self.clients.matchAll({ type: 'window' });
        for (const w of windows) w.navigate(w.url);
      })(),
    );
  });

  self.addEventListener('fetch', (event) => {
    const init = navigationInit(event.request);
    if (!init) return;
    // On a network error, fall back to the request as the browser made it,
    // so it fails (or not) just as it would without the worker.
    event.respondWith(fetch(event.request.url, init).catch(() => fetch(event.request)));
  });
}

if (typeof module === 'object' && module.exports) {
  module.exports = { VERSION, navigationInit };
}
