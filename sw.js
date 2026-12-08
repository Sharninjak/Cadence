const CACHE_NAME = 'cadence-shell-v5';
const APP_ASSETS = [
  'index.html',
  'manifest.json',
  'icon.svg',
  'assets/theme.css',
  'assets/reconcile.js',
  'assets/store.js',
  'assets/sync.js',
  'assets/domain.js',
  'assets/life.js',
  'assets/attachments.js',
  'assets/calendar.js',
  'assets/ui.js',
  'assets/daily.js',
  'assets/misc-annotations.js',
  'assets/misc-annotations-ui.js',
  'assets/dashboard.js',
  'assets/app.js',
  'assets/pwa.js',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const requests = APP_ASSETS.map(path => new Request(new URL(path, self.registration.scope), { cache: 'reload' }));
    await cache.addAll(requests);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('cadence-shell-') && name !== CACHE_NAME).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;

  const relativePath = decodeURIComponent(url.pathname.slice(scope.pathname.length));
  const isAppNavigation = request.mode === 'navigate' && (relativePath === '' || relativePath === 'index.html');
  const isAppAsset = APP_ASSETS.includes(relativePath);
  if (!isAppNavigation && !isAppAsset) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cacheUrl = isAppNavigation ? new URL('index.html', scope) : new URL(relativePath, scope);
    const cacheKey = new Request(cacheUrl.href);
    try {
      const response = await fetch(request, { cache: 'no-store' });
      if (response.ok) await cache.put(cacheKey, response.clone());
      return response;
    } catch {
      const cached = await cache.match(cacheKey);
      return cached || new Response('Offline and this app resource has not been cached.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  })());
});
