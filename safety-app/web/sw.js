// Service worker: האפליקציה נפתחת גם בלי קליטה (הקבצים שמורים), ומתעדכנת לבד כשיש רשת.
const CACHE = 'shetach-batuach-v1';
const SHELL = [
  './',
  './index.html',
  './config.js',
  './manifest.webmanifest',
  './css/app.css',
  './icons/icon-192.png',
  './icons/icon.svg',
  './js/app.js',
  './js/api.js',
  './js/dom.js',
  './js/icons.js',
  './js/image.js',
  './js/drafts.js',
  './js/share.js',
  './js/views/login.js',
  './js/views/dashboard.js',
  './js/views/project.js',
  './js/views/feed.js',
  './js/views/post.js',
  './js/views/newpost.js',
  './js/views/records.js',
  './js/views/reports.js',
  './js/views/admin.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // קבצי האפליקציה: קודם רשת (כדי לקבל עדכונים), ואם אין — מהשמור
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
    );
    return;
  }

  // גופנים: מהשמור, ובמקביל מתעדכנים
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(CACHE).then((c) =>
        c.match(req).then((hit) => {
          const net = fetch(req).then((res) => {
            if (res.ok || res.type === 'opaque') c.put(req, res.clone());
            return res;
          }).catch(() => hit);
          return hit || net;
        })
      )
    );
  }
});
