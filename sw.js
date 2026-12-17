// ANVIL service worker.
// - Keeps ANVIL itself working offline (network first, so a new version comes through when online).
// - Serves the app copies ANVIL downloaded: ./v/<blob sha>/<file name> comes out of the 'hub-files' cache,
//   so an app opens as a real top-level page (its own viewport, safe areas, reload works, offline too).
// Everything else (GitHub, CDNs the apps load) goes straight to the network.
const SHELL = 'hub-shell-v6', FILES = 'hub-files';
const SHELL_FILES = ['./', 'index.html', 'tasks.mjs', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('hub-shell-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const scope = () => new URL(self.registration.scope);
const missing = hub => new Response(
  `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not on this device</title>
<body style="font:16px -apple-system,system-ui,sans-serif;padding:max(24px,env(safe-area-inset-top)) 24px;line-height:1.45">
<h2>This copy is no longer on this device</h2><p>It was cleared to save space. Open it again from ANVIL.</p>
<p><a href="${hub}" style="font-weight:600">◂ Back to ANVIL</a></p></body>`,
  { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url), sc = scope();
  if (req.method !== 'GET' || url.origin !== sc.origin || !url.pathname.startsWith(sc.pathname)) return;
  const rest = url.pathname.slice(sc.pathname.length);

  if (rest.startsWith('v/')) {
    e.respondWith(caches.open(FILES)
      .then(c => c.match(url.origin + url.pathname))
      .then(hit => hit || missing(sc.href)));
    return;
  }

  if (rest === '' || SHELL_FILES.includes(rest)) {
    e.respondWith(fetch(req, { cache: 'no-store' })
      .then(r => { if (r.ok) { const copy = r.clone(); caches.open(SHELL).then(c => c.put(rest === '' ? './' : rest, copy)); } return r; })
      .catch(() => caches.open(SHELL).then(c => c.match(rest === '' || rest === 'index.html' ? './' : rest))
        .then(hit => hit || caches.match(req))));
  }
});
