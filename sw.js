// Service worker : permet d'installer l'application et de l'ouvrir même avec une connexion faible.
// Stratégie « réseau d'abord » : la dernière version publiée est toujours chargée quand Internet est disponible.
const CACHE = "at-app-20261208210907";
const SHELL = ["./", "index.html", "config.js", "standalone.js", "manifest.webmanifest", "logo.png", "icon-192.png", "icon-512.png", "notif-icon.png", "badge.png", "pdf-lib.min.js", "jszip.min.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return; // Supabase et CDN : jamais mis en cache ici
  // Requête refaite par adresse : une requête de navigation ne peut pas être copiée avec des options (sinon la vieille copie était servie).
  e.respondWith(fetch(u.href,{cache:"no-cache",credentials:"same-origin"}).then(r => { if (r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); } return r; })
    .catch(() => caches.match(e.request).then(m => m || caches.match("index.html"))));
});

// Notifications : affichage, pastille sur l'icône et ouverture de la bonne page
async function majPastille() { try { const n = (await self.registration.getNotifications()).length; if (self.navigator.setAppBadge) { n ? await self.navigator.setAppBadge(n) : await self.navigator.clearAppBadge(); } } catch (e) {} }
self.addEventListener("push", e => {
  let m = {}; try { m = e.data ? e.data.json() : {}; } catch (x) { m = { title: "Action Trauma", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(m.title || "Action Trauma", { body: m.body || "", icon: "notif-icon.png", badge: "badge.png", tag: m.tag || undefined, renotify: !!m.tag, data: { url: m.url || "#accueil" } }).then(majPastille));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = new URL("./" + ((e.notification.data && e.notification.data.url) || ""), self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async cs => {
    for (const c of cs) { if (c.url.startsWith(self.registration.scope)) { await c.focus(); c.postMessage({ go: url }); return majPastille(); } }
    await self.clients.openWindow(url); return majPastille();
  }));
});
self.addEventListener("notificationclose", e => { e.waitUntil(majPastille()); });
