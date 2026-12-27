// =====================================================================
//  CertReady — Service Worker
//
//  IMPORTANT: bump CACHE_NAME (e.g. certready-v2, certready-v3) every
//  time you deploy a new version of CertReady.html. This triggers the
//  old cache to be deleted and users to get the fresh file on next visit.
// =====================================================================

const CACHE_PREFIX = 'certready-';
const CACHE_NAME = CACHE_PREFIX + 'v3';

// Files the app loads from other sites. Without Supabase the page's main
// script stops at once, so these have to be saved for offline use too.
// Keep the URLs identical to the <script> and <link> tags in the HTML.
// (Ably is left out: it only runs multiplayer, which needs a connection.)
const LIBRARIES = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2',
  'https://cdnjs.cloudflare.com/ajax/libs/canvas-confetti/1.9.2/confetti.browser.min.js',
  'https://fonts.googleapis.com/css2?family=Sour+Gummy:wght@400;600;700&display=swap'
];
const FONT_FILES = 'https://fonts.gstatic.com/';

// Page addresses are stored without ?query or #hash, so sign-in links are
// never saved and every way of opening the page finds the same copy.
function cacheKey(request) {
  if (request.mode !== 'navigate') return request.url;
  const url = new URL(request.url);
  return url.origin + url.pathname;
}

async function fetchAndStore(cache, key, request, options) {
  const response = await fetch(request, options);
  if (response.ok) await cache.put(key, response.clone());
  return response;
}

// Save the page that is open right now plus the libraries. A file that fails
// here is picked up by the fetch handler the next time it loads.
async function saveForOffline() {
  const cache = await caches.open(CACHE_NAME);
  const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const pages = tabs
    .filter(tab => tab.url.startsWith(self.registration.scope))
    .map(tab => { const url = new URL(tab.url); return url.origin + url.pathname; });
  await Promise.allSettled([
    ...[...new Set(pages)].map(url => fetchAndStore(cache, url, url, { cache: 'no-cache' })),
    ...LIBRARIES.map(url => fetchAndStore(cache, url, url, { mode: 'cors', credentials: 'omit' }))
  ]);
}

// ── INSTALL ──────────────────────────────────────────────────────────
// Skip waiting so the new SW activates immediately without needing all
// tabs to be closed first.
self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(saveForOffline());
});

// ── ACTIVATE ─────────────────────────────────────────────────────────
// Delete this app's caches from previous versions (other apps on the same
// github.io address keep theirs), then claim all open tabs so this SW starts
// handling requests right away. If this replaced an older version, tell the
// open pages so they can show the "updated" toast.
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const old = (await caches.keys())
      .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME);
    await Promise.all(old.map(key => caches.delete(key)));
    await self.clients.claim();
    if (!old.length) return;
    const tabs = await self.clients.matchAll({ type: 'window' });
    tabs.forEach(tab => tab.postMessage({ type: 'SW_UPDATED' }));
  })());
});

// ── FETCH ─────────────────────────────────────────────────────────────
// Strategy by request type:
//
//   Supabase API, Gumroad, Ably, non-GET requests → left alone
//   The app's own files, LIBRARIES and font files → stale-while-revalidate
//     • Serve cached version instantly (fast + works offline)
//     • Always update the cache in the background for next time
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const sameOrigin = new URL(request.url).origin === self.location.origin;
  const external = LIBRARIES.includes(request.url) || request.url.startsWith(FONT_FILES);
  if (!sameOrigin && !external) return;

  const key = cacheKey(request);
  const opened = caches.open(CACHE_NAME);
  const fromNetwork = opened.then(cache => external
    ? fetchAndStore(cache, key, request.url, { mode: 'cors', credentials: 'omit' })
    : fetchAndStore(cache, key, request));

  // Keep the worker alive until the background update has been saved
  event.waitUntil(fromNetwork.catch(() => {}));

  event.respondWith((async () => {
    const cached = await (await opened).match(key);
    if (cached) return cached;
    try {
      return await fromNetwork;
    } catch {
      if (request.mode !== 'navigate') return Response.error();
      return new Response('Offline — open CertReady while connected first.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
  })());
});
