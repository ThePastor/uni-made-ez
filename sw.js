/* UNI Made EZ — service worker, build 2.100.
   Keeps a copy of the page so it opens with no connection, and lets the browser install it
   to a home screen. The whole app is one file, so the "offline copy" really is just that file
   plus its icons; nothing here touches your subjects, which live in the browser's own storage. */
const V = '2.100';
const APP = 'umez-app-v' + V;      // the page and its icons, replaced whole on every build
const RUNTIME = 'umez-runtime-v1'; // web fonts, kept across builds
const TUTOR = 'umez-tutor-lib-v1'; // the voice tutor's program files, kept across builds

const SHELL = ['./', './index.html', './manifest.webmanifest', './sync.json', './icon-192.png', './icon-512.png', './icon-512-maskable.png', './apple-touch-icon.png'];

self.addEventListener('install', e => {
  // addAll fails as a unit; a partial cache would be worse than none, so let it reject quietly
  e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL)).catch(() => {}));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    // only this app's own old caches: the voice tutor's model files live in caches the tutor's
    // libraries own (webllm/*, transformers-cache) and must survive every update — they are the
    // one-time download
    await Promise.all(keys.filter(k => /^umez-/.test(k) && k !== APP && k !== RUNTIME && k !== TUTOR).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// the page asks for the new build to take over when you press Reload on its toast
self.addEventListener('message', e => { if (e.data && e.data.type === 'skip-waiting') self.skipWaiting(); });

/* Cross-origin isolation (v2.83). GitHub Pages cannot send these two headers, so the worker adds them
   to the page. With them the browser lets the voice tutor's WebAssembly use several processor cores
   instead of one, which makes the downloaded voice several times faster. "credentialless" keeps
   everything the app loads from other sites working: those requests simply carry no cookies.
   Nothing about what the page sends changes. */
function isolated(res) {
  if (!res || res.status === 0 || res.type === 'opaque' || res.type === 'opaqueredirect') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Embedder-Policy', 'credentialless');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

// A stalled connection is not the same as no connection. Without a deadline the worker can sit
// waiting on a request that will never answer — and because the worker owns the response, the
// page's load event never fires and the tab spins. Every network call it makes gets a deadline.
function timedFetch(req, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  return fetch(req, { signal: ctl.signal }).finally(() => clearTimeout(t));
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // The page itself: network first, so a new build is picked up as soon as it is published,
  // and the cached copy is only used when the network cannot answer.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const fresh = await timedFetch(req, 4000);
        if (fresh && fresh.ok) { const c = await caches.open(APP); await c.put('./index.html', fresh.clone()); }
        return isolated(fresh);
      } catch (err) {
        const c = await caches.open(APP);
        const hit = (await c.match('./index.html')) || (await c.match('./'));
        if (hit) return isolated(hit);
        return new Response('<h1>Offline</h1><p>Open UNI Made EZ once with a connection and it will work without one after that.</p>',
            { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }

  /* sync.json is CONFIGURATION, not an asset, and the difference matters. It exists so the counter's
     key can be changed by editing one small file — no rebuild, no 2 MB upload. Serving it from the
     cache first defeats exactly that: an installed app, or any browser that already has this worker,
     keeps the old file until the next version bump, so the new key never arrives and the counter
     goes on recording nothing. That is not hypothetical — it is what happened the first time the
     real key was published, and the page went on reading PASTE_THE_PUBLISHABLE_KEY_HERE.
     Network first, with the cached copy kept only as the offline fallback. */
  if (url.origin === location.origin && url.pathname.endsWith('/sync.json')) {
    e.respondWith((async () => {
      try {
        const fresh = await timedFetch(req, 3000);
        if (fresh && fresh.ok) { const c = await caches.open(APP); await c.put(req, fresh.clone()); }
        return fresh;
      } catch (err) {
        const c = await caches.open(APP);
        return (await c.match(req)) || (await c.match('./sync.json')) ||
          new Response('{}', { headers: { 'content-type': 'application/json' } });
      }
    })());
    return;
  }

  // Icons and the manifest: from the cache, which is where they were put at install.
  if (url.origin === location.origin) {
    e.respondWith(caches.match(req).then(hit => hit || timedFetch(req, 6000).then(res => {
      if (res && res.ok) { const copy = res.clone(); caches.open(APP).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => hit || Response.error())));
    return;
  }

  // The voice tutor's program files (exact versions on jsDelivr, which never change: web-llm,
  // kokoro-js and every module they import) are kept after the first download, so the tutor starts with no connection.
  // The model weights are cached by those libraries themselves; this covers their code and the
  // voice files, which the voice library fetches without caching — and, from v2.86, the pinned
  // webR release that runs the R course's code (every file under its version folder).
  if ((url.hostname === 'webr.r-wasm.org' && /^\/v\d+\.\d+\.\d+\//.test(url.pathname)) ||
      (url.hostname === 'huggingface.co' && /\/Kokoro-82M[^/]*\/resolve\/[^/]+\/voices\//.test(url.pathname)) ||
      url.hostname === 'cdn.jsdelivr.net' && /^\/npm\/(@[^/]+\/)?[^/@]+@\d[^/]*\//.test(url.pathname)) {
    e.respondWith(caches.open(TUTOR).then(c => c.match(req).then(hit => hit || fetch(req).then(res => {
      if (res && res.ok) c.put(req, res.clone());
      return res;
    }))));
    return;
  }

  // Nothing else is intercepted. The typefaces used to need a route here because they came from
  // Google's font CDN; since v2.27 they are embedded in the page itself, so there is no font
  // request to cache and no third party to reach. Everything else off-origin (the scan reader,
  // reading a web address) is left alone — those need the network.
});
