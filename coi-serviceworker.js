/* Cross-origin isolation helper.
   The multi-threaded Vina build needs SharedArrayBuffer, which browsers only
   grant to cross-origin-isolated pages. Static hosts such as GitHub Pages can't
   send COOP/COEP headers, so a service worker adds them to every response and
   the page reloads once under isolation.
   Approach after Guido Zuidhof's coi-serviceworker (MIT). */

if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

  self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;

    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.status === 0) return res;
          const headers = new Headers(res.headers);
          headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
          headers.set('Cross-Origin-Opener-Policy', 'same-origin');
          headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
          return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
        })
        .catch((e) => console.error(e))
    );
  });
} else {
  (() => {
    if (window.crossOriginIsolated) return;
    if (!window.isSecureContext || !navigator.serviceWorker) return;
    navigator.serviceWorker.register(window.document.currentScript.src).then((reg) => {
      reg.addEventListener('updatefound', () => window.location.reload());
      if (reg.active && !navigator.serviceWorker.controller) window.location.reload();
    }).catch((e) => console.error('COI service worker:', e));
  })();
}
