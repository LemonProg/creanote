// Permet d'ouvrir CreaNote sans réseau, et sert les images et les vidéos gardées dans la base du téléphone.
declare const VERSION: string, FILES: string[];
const sw = self as any, SHELL = "coque-" + VERSION, SMALL = "vignettes", MANY = 1500;

sw.addEventListener("install", (e: any) => e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))));
sw.addEventListener("activate", (e: any) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("coque-") && k !== SHELL) await caches.delete(k);
  const c = await caches.open(SMALL), l = await c.keys();
  for (const r of l.slice(0, Math.max(0, l.length - MANY))) await c.delete(r);
  await sw.clients.claim();
})()));
// La page le demande à son ouverture seulement : changer de version en cours de route mélangerait les deux.
sw.addEventListener("message", (e: any) => { if (e.data === "remplace") sw.skipWaiting(); });

async function picture(req: Request, url: URL, client: string) {
  const hash = url.pathname.split("/file/")[1], w = +(url.searchParams.get("w") ?? 0), key = `${url.origin}${url.pathname}?w=${w}`;
  const store = w ? await caches.open(SMALL) : null, kept = await store?.match(key);
  if (kept) return kept;
  const page = (await sw.clients.get(client)) ?? (await sw.clients.matchAll())[0];
  if (!page) return new Response(null, { status: 404 });
  const line = new MessageChannel(), range = req.headers.get("range");
  const r: any = await new Promise((done) => {
    line.port1.onmessage = (e) => done(e.data); setTimeout(() => done(null), 30000);
    page.postMessage({ file: { hash, w, range } }, [line.port2]);
  });
  const h: Record<string, string> = { "content-type": url.searchParams.get("t") ?? "", "accept-ranges": "bytes", "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (!h["content-type"]) h["content-type"] = r?.small ? r.data.type : "image/*";
  if (!r) return new Response(null, { status: 404 });
  if (r.bad) return new Response(null, { status: 416, headers: { "content-range": `bytes */${r.bad}` } });
  if (r.range) return new Response(r.data, { status: 206, headers: { ...h, "content-range": r.range, "content-length": String(r.data.size) } });
  const out = new Response(r.data, { headers: h });
  if (r.small) await store!.put(key, out.clone()).catch(() => {});
  return out;
}

sw.addEventListener("fetch", (e: any) => {
  const url = new URL(e.request.url), home = new URL(sw.registration.scope);
  if (e.request.method !== "GET" || url.origin !== home.origin || !url.pathname.startsWith(home.pathname)) return;
  if (url.pathname.startsWith(home.pathname + "file/")) return e.respondWith(picture(e.request, url, e.clientId));
  e.respondWith(caches.open(SHELL).then(async (c) => (await c.match(e.request.mode === "navigate" ? home.href : e.request, { ignoreSearch: true })) ?? fetch(e.request)));
});
