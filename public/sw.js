const CACHE_NAME = 'chat-app-v1';
const ASSETS = [
  '/',
  '/index.html',
  '/css/style.css',
  '/js/auth.js',
  '/logo.svg'
];

// Install Service Worker
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

// Activate Service Worker
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)));
    })
  );
});

// Fetch Assets (Network First, fallback to Cache)
self.addEventListener('fetch', (e) => {
  // Don't cache API calls or WebSocket connections
  if (e.request.url.includes('/api/') || e.request.url.startsWith('ws')) return;
  
  e.respondWith(
    fetch(e.request).catch(() => caches.match(e.request))
  );
});