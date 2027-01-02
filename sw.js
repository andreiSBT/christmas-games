/* Lets the installed game open without internet. It always asks for the newest version first and uses the copy on the phone when that fails or takes
   too long. The leaderboard (api/) is never kept: it is online only. */
const BOX = 'christmas-games-1';
const MUST = ['./', 'favicon.ico', 'icon-192.png', ...['winter', 'spring', 'summer', 'autumn'].flatMap(w => [`icons/${w}.png`, `icons/${w}-tab.png`, `app-${w}.webmanifest`])];
const NICE = ['stockfish/stockfish-19-lite-single.js', 'stockfish/stockfish-19-lite-single.wasm']; // the chess computer, nearly 2 MB

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(BOX).then(async box => { await box.addAll(MUST.map(u => new Request(u, {cache: 'reload'}))); await box.addAll(NICE).catch(() => {}) }));
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('christmas-games-') && k !== BOX) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const q = e.request, url = new URL(q.url), here = new URL('./', self.location);
  if (q.method !== 'GET' || url.origin !== here.origin || !url.pathname.startsWith(here.pathname) || url.pathname.startsWith(here.pathname + 'api/')) return;
  const page = q.mode === 'navigate', home = url.pathname === here.pathname || url.pathname === here.pathname + 'index.html';
  if (page && !home) return;
  const key = page ? here.href : url.origin + url.pathname;
  const fresh = fetch(q).then(async r => { if (r.ok && r.status === 200 && r.type === 'basic' && !r.redirected) await (await caches.open(BOX)).put(key, r.clone()); return r });
  e.waitUntil(fresh.catch(() => {}));
  e.respondWith((async () => {
    const kept = await caches.match(key);
    if (!kept) return fresh;
    if (!page) return url.pathname.includes('/stockfish/') || url.pathname.includes('/icons/') ? kept : fresh.catch(() => kept);
    const slow = new Promise(done => setTimeout(done, 3000, kept)); // a bad connection shouldn't keep you waiting
    return Promise.race([fresh.then(r => r.ok ? r : kept).catch(() => kept), slow]);
  })());
});
