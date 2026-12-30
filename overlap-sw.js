// Overlap: keeps a copy of the game page so it opens without a connection.
// Always tries the live page first, so a new upload shows up straight away and
// there is no version number to change. Separate from sw.js, which is CertReady's.
const CACHE = 'overlap-page', PAGE = '/overlap.html';

const fetchPage = async () => {
  const response = await fetch(PAGE, { cache: 'no-cache' });
  if (response.ok) await (await caches.open(CACHE)).put(PAGE, response.clone());
  return response;
};

self.addEventListener('install', event => { self.skipWaiting(); event.waitUntil(fetchPage().catch(() => {})); });

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || new URL(request.url).pathname !== PAGE) return;   // everything else is left alone
  const live = fetchPage();
  event.waitUntil(live.catch(() => {}));
  event.respondWith((async () => {
    const saved = await (await caches.open(CACHE)).match(PAGE);
    if (!saved) return live;
    // No connection, a server error or over 4 seconds: open the saved copy
    const late = new Promise(done => setTimeout(done, 4000, null));
    const response = await Promise.race([live.catch(() => null), late]);
    return response && response.ok ? response : saved;
  })());
});
