// Service worker : l'application s'ouvre même sans connexion (les ventes sont déjà locales).
const V = 'ls-pos-v4';
const SHELL = ['./', 'index.html', 'config.js', 'saas.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const CDN = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net']; // bibliothèques (codes-barres, PDF, scan) mises en cache à la 1re utilisation

self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  const u = new URL(r.url), same = u.origin === location.origin;
  if (!same && !CDN.includes(u.hostname)) return; // WhatsApp, Telegram, e-mail… : jamais en cache
  if (r.mode === 'navigate') { // page : réseau d'abord (mises à jour), cache si hors ligne
    e.respondWith(fetch(r).then(res => { const cp = res.clone(); caches.open(V).then(c => c.put('index.html', cp)); return res; }).catch(() => caches.match('index.html')));
    return;
  }
  e.respondWith(caches.match(r).then(hit => hit || fetch(r).then(res => {
    if (res.ok || res.type === 'opaque') { const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); }
    return res;
  })));
});
