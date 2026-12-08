const CACHE = 'ziq-shell-__V__';
const AUDIO_CACHE = 'ziq-audio-v1';
const OFFLINE_API = ['/api/session', '/api/users', '/api/tracks', '/api/playlists'];
const SHELL = ['/', '/index.html', '/style.css', '/manifest.webmanifest', '/fonts/baloo2.woff2', '/fonts/caveat.woff2',
  '/js/base.js', '/js/bibliotheque.js', '/js/ordre.js', '/js/selection.js', '/js/playlists.js', '/js/lecteur.js', '/js/telechargements.js', '/js/parametres.js', '/js/demarrage.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // the audio cache is kept: it holds what the user asked to have offline, not a copy of the shell.
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== AUDIO_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// online this never changes anything: the network answers first, exactly as without a service worker.
// offline, a track kept for offline use is served from the cache. The audio element asks for byte ranges
// and refuses a plain 200 in that case, so the cached body is sliced and answered as a 206.
async function streamOrCache(request) {
  try {
    return await fetch(request);
  } catch (err) {
    const cache = await caches.open(AUDIO_CACHE);
    const hit = await cache.match(new URL(request.url).pathname);
    if (!hit) throw err;

    const type = hit.headers.get('Content-Type') || 'audio/mpeg';
    // a Blob, not an ArrayBuffer: the browser keeps it on disk and slices it without reading it all.
    // The buffer used to load the whole file into memory on every seek, 60 MB each for an hour of podcast.
    const blob = await hit.blob();
    const range = request.headers.get('range');
    if (!range) {
      return new Response(blob, {
        status: 200,
        headers: { 'Content-Type': type, 'Content-Length': String(blob.size), 'Accept-Ranges': 'bytes' },
      });
    }

    const match = /bytes=(\d*)-(\d*)/.exec(range) || [];
    const start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : blob.size - 1;
    if (end >= blob.size) end = blob.size - 1;
    if (start >= blob.size || start > end) {
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + blob.size } });
    }

    const slice = blob.slice(start, end + 1, type);
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Type': type,
        'Content-Length': String(slice.size),
        'Content-Range': 'bytes ' + start + '-' + end + '/' + blob.size,
        'Accept-Ranges': 'bytes',
      },
    });
  }
}

// network first: the shell stays fresh while you develop, and the cache only answers when you are offline.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;

  if (url.pathname.startsWith('/api/stream/')) {
    event.respondWith(streamOrCache(event.request));
    return;
  }
  // the library itself, not only the audio: offline, a kept track is useless if the list never loads.
  // Network first, so online nothing changes. Shared by whoever uses this browser, like the audio cache.
  if (OFFLINE_API.includes(url.pathname) || url.pathname.startsWith('/api/thumb/')) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(AUDIO_CACHE).then(cache => cache.put(event.request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.open(AUDIO_CACHE).then(cache => cache.match(event.request)).then(hit => hit || Response.error()))
    );
    return;
  }
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then(cache => cache.put(event.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(event.request).then(hit => hit || caches.match('/index.html')))
  );
});
