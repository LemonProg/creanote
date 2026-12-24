// Capture depuis le navigateur : la vraie extension dans Chromium, reliée à l'application comme sur un Mac.
// Usage : node capture.mjs [dossier des captures]
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { instance, until, cleanup, tmp } from "./lib.mjs";
const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
const root = new URL("..", import.meta.url).pathname, bin = root + "target/debug/creanote-dev", step = (t) => console.log("  ok  " + t);
const executablePath = process.env.CHROME ?? "/usr/bin/google-chrome";

const png = readFileSync(root + "app/icons/128x128@2x.png"), vues = [];
const serve = (port, f) => new Promise((ok) => { const s = createServer(f).listen(port, "127.0.0.1", () => ok(s)); });
const html = (og) => `<!doctype html><meta charset=utf-8><title>Titre d'onglet</title><meta property="og:title" content="Une lampe &amp; son ombre"><meta property="og:description" content="Chêne et laiton"><meta property="og:url" content="${og}"><meta property="og:image" content="/meme.png">
<body style="margin:30px;background:#f3e9dc;font:18px sans-serif"><h1>Atelier du soir</h1><p id=t>Un texte à garder.</p><img id=a src=/meme.png width=200> <img id=b src=http://127.0.0.1:4672/autre.png width=200> <img id=c src=http://127.0.0.1:4672/garde.png width=200><div style=height:1600px></div><img id=d src=/dessin.svg width=300>`;
const web = [
  await serve(4671, (q, r) => {
    if (q.url === "/meme.png") return r.setHeader("content-type", "image/png").end(png);
    if (q.url === "/dessin.svg") return r.setHeader("content-type", "image/svg+xml").end('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#c8553d"/></svg>');
    r.setHeader("content-type", "text/html").end(html(q.url === "/suite" ? "http://127.0.0.1:4671/avant" : "http://127.0.0.1:4671/"));
  }),
  // Un autre site, qui n'autorise pas la lecture. « garde.png » se refuse à toute autre chose qu'une page web.
  await serve(4672, (q, r) => { vues.push(q.url); if (q.url === "/garde.png" && !q.headers["sec-fetch-dest"]) return r.writeHead(403).end(); r.setHeader("content-type", "image/png").end(png); }),
];

let nav;
try {
  const dir = tmp(), profil = tmp(), ext = tmp(), app = await instance(4670, dir), { home } = await app.rpc("init");
  const b = await app.rpc("new_board", { title: "Moodboard 100 % lampes" }); await app.rpc("apply", { groups: [{ b: home, ops: [{ o: "new", id: "v1", v: { type: "board", ref: b, x: 0, y: 0 } }] }] });
  const cartes = async (x = b) => Object.values((await app.rpc("open", { id: x })).items).filter((v) => v.in === "unsorted").sort((p, q) => p.o - q.o), derniere = async () => (await cartes()).at(-1);

  // Le relais seul : refuse une autre extension, et la capture non activée.
  const direct = (origin, q) => { const m = Buffer.from(JSON.stringify(q)), n = Buffer.alloc(4); n.writeUInt32LE(m.length); const r = spawnSync(bin, [origin], { input: Buffer.concat([n, m]), env: { ...process.env, CREANOTE_DONNEES: dir } }); return r.stdout.length ? JSON.parse(r.stdout.subarray(4)) : null; };
  execFileSync(bin, ["--extension", ext, profil]);
  const hote = JSON.parse(readFileSync(profil + "/NativeMessagingHosts/app.creanote.navigateur.json")), [moi] = hote.allowed_origins;
  assert.equal(hote.allowed_origins.length, 1); assert.equal(direct("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/", { do: "boards" }), null);
  assert.match(direct(moi, { do: "boards" }).err, /Active d'abord/);
  await app.rpc("browser_on", { on: true });
  assert.ok(direct(moi, { do: "boards" }).boards.length === 2); assert.match(direct(moi, { do: "open", id: b }).err, /inconnue/);
  step("fermé par défaut, réservé à notre extension, aucune lecture de carte");

  // Sans barre d'outils à cliquer, l'essai donne d'avance l'accès que donnerait le clic (« activeTab »).
  const m = JSON.parse(readFileSync(ext + "/manifest.json")); writeFileSync(ext + "/manifest.json", JSON.stringify({ ...m, host_permissions: ["<all_urls>"] }));
  nav = await chromium.launchPersistentContext(profil, { executablePath, channel: undefined, headless: false, args: ["--headless=new", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`], ignoreDefaultArgs: ["--disable-extensions"], env: { ...process.env, CREANOTE_DONNEES: dir }, viewport: { width: 1000, height: 700 } });
  const sw = nav.serviceWorkers()[0] ?? await nav.waitForEvent("serviceworker"); assert.equal(new URL(sw.url()).host, new URL(moi).host);
  await until("bonjour de l'extension", async () => (await app.rpc("browser")).seen);
  step("l'extension se charge et se présente à l'application");

  const p = nav.pages()[0]; await p.goto("http://127.0.0.1:4671/");
  await sw.evaluate((b) => chrome.storage.local.set({ b, titre: "Moodboard 100 % lampes" }), b);
  const clic = (info) => sw.evaluate(async (info) => { const [tab] = await chrome.tabs.query({ url: "http://127.0.0.1/*" }); chrome.contextMenus.onClicked.dispatch({ frameId: 0, ...info }, tab); }, info);
  const arrive = async (n) => { await until(`carte ${n}`, async () => (await cartes()).length === n); return derniere(); };
  let v;
  await clic({ menuItemId: "image", srcUrl: "http://127.0.0.1:4671/meme.png" }); v = await arrive(1);
  assert.deepEqual([v.type, v.nw, v.nh, v.name, v.mime], ["image", 256, 256, "meme.png", "image/png"]);
  await until("mot dans la page", () => p.evaluate(() => [...document.documentElement.children].some((e) => e.style.zIndex === "2147483647" && e.shadowRoot === null && !e.textContent)));
  await clic({ menuItemId: "image", srcUrl: "http://127.0.0.1:4672/autre.png" }); v = await arrive(2); assert.equal(v.nw, 256);
  await clic({ menuItemId: "image", srcUrl: "http://127.0.0.1:4672/garde.png" }); v = await arrive(3); assert.ok(vues.filter((u) => u === "/garde.png").length > 1); assert.deepEqual([v.type, v.nw, v.nh, v.mime], ["image", 200, 200, "image/webp"]);
  await clic({ menuItemId: "image", srcUrl: "http://127.0.0.1:4671/dessin.svg" }); v = await arrive(4); assert.deepEqual([v.nw, v.nh], [300, 200]);
  step("une image : du site, d'un autre site, protégée, en SVG");

  await clic({ menuItemId: "page" }); v = await arrive(5);
  assert.deepEqual([v.type, v.url, v.title, v.desc, !!v.prev], ["link", "http://127.0.0.1:4671/", "Une lampe & son ombre", "Chêne et laiton", true]);
  await p.evaluate(() => getSelection().selectAllChildren(document.getElementById("t"))); await clic({ menuItemId: "selection", selectionText: "Un texte" }); v = await arrive(6);
  assert.deepEqual(v.text.d.map((r) => r[0]).join(""), "Un texte à garder.\nUne lampe & son ombre\n"); assert.equal(v.text.d.find((r) => r[1].a)[1].a, "http://127.0.0.1:4671/");
  await p.goto("http://127.0.0.1:4671/suite"); await clic({ menuItemId: "page" }); v = await arrive(7); assert.deepEqual([v.title, v.desc ?? null, !!v.prev], ["Titre d'onglet", null, true]);
  step("une page avec son image, un texte avec sa source, une page qui a changé sans le dire");

  // La fenêtre de l'extension, ouverte sur la page.
  // Ici dans un onglet : on lui désigne la page, que le navigateur lui donnerait sous l'icône.
  const f = await nav.newPage(), id = await sw.evaluate(async () => (await chrome.tabs.query({ url: "http://127.0.0.1/*" }))[0].id);
  await f.addInitScript((id) => { chrome.tabs.query = async () => [await chrome.tabs.get(id)]; }, id); await f.goto(moi + "fenetre.html");
  await f.locator("#grille button").first().waitFor(); assert.equal(await f.locator("#titre").innerText(), "Moodboard 100 % lampes"); await f.setViewportSize({ width: 340, height: 560 });
  if (shots) await f.screenshot({ path: shots + "/fenetre.png" });
  await f.locator("#ou").click(); await f.locator("#liste button").nth(1).waitFor(); await f.locator("#q").fill("mood"); await until("recherche", async () => (await f.locator("#liste button").count()) === 1);
  if (shots) await f.screenshot({ path: shots + "/tableaux.png" });
  await f.locator("#liste button").click(); await f.locator("#grille button").first().click(); await arrive(8); await f.locator("#mot", { hasText: "à trier" }).waitFor();
  await p.bringToFront(); await f.evaluate(() => document.getElementById("shot").click()); v = await arrive(9); assert.equal(v.mime, "image/webp"); assert.ok(v.nw >= 300);
  if (shots) await f.screenshot({ path: shots + "/envoye.png" });
  step("la fenêtre : choix du tableau, images de la page, capture d'écran");
  await f.close();

  // Un site ne peut ni parler à l'extension, ni lire ses fichiers, ni joindre l'application.
  const avant = (await cartes()).length, vol = await p.evaluate(async (o) => ({ api: typeof globalThis.chrome?.runtime?.sendMessage, fichier: await fetch(o + "fond.js").then(() => "lu", () => "refusé"), cadre: await new Promise((ok) => { const i = document.createElement("iframe"); i.src = o + "fenetre.html"; i.onload = () => { try { ok(i.contentDocument ? "vide" : "refusé"); } catch { ok("refusé"); } }; document.body.append(i); setTimeout(() => ok("refusé"), 1500); }) }), moi);
  assert.deepEqual([vol.api, vol.fichier], ["undefined", "refusé"]); assert.ok(!nav.pages().some((x) => x.frames().some((y) => y !== x.mainFrame() && y.url().includes("fenetre.html"))));
  assert.equal((await cartes()).length, avant);
  step("un site ne peut rien appeler, rien lire, rien écrire");

  await app.rpc("browser_on", { on: false }); await clic({ menuItemId: "page" });
  await until("refus gardé", async () => /Active d'abord/.test((await sw.evaluate(() => chrome.storage.session.get("echec"))).echec ?? "") || nav.pages().some((x) => x.url().includes("fenetre.html")));
  assert.equal((await cartes()).length, avant); await app.rpc("browser_on", { on: true });
  step("capture coupée : plus rien n'entre");

  // Côté CreaNote : l'écran qui aide à relier, et le mot à l'arrivée.
  const n2 = await chromium.launch({ executablePath }), c = await n2.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }); c.on("pageerror", (e) => { throw e; });
  await app.rpc("browser_on", { on: false }); await c.goto(app.url); await c.locator("body.ready").waitFor(); await c.keyboard.press("Escape");
  await c.keyboard.press("Control+k"); await c.keyboard.type("capturer navigateur"); await c.keyboard.press("Enter"); await c.getByRole("button", { name: "Relier le navigateur" }).click(); await c.locator(".steps").waitFor();
  if (shots) await c.locator(".modal.browser").screenshot({ path: shots + "/relier.png" });
  direct(moi, { do: "hello" }); await c.locator(".linked").waitFor(); if (shots) await c.locator(".modal.browser").screenshot({ path: shots + "/relie.png" });
  await c.keyboard.press("Escape"); direct(moi, { do: "add", kind: "text", text: "Arrivé", b });
  await c.locator(".toast", { hasText: "Reçu du navigateur" }).getByRole("button").click(); await c.locator(".side .card", { hasText: "Arrivé" }).waitFor(); await c.waitForTimeout(400); if (shots) await c.screenshot({ path: shots + "/a-trier.png" });
  await n2.close(); step("CreaNote guide la liaison, puis montre ce qui arrive");
  console.log("Capture : tout est bon.");
} catch (e) { console.error(e); process.exitCode = 1; } finally { await nav?.close().catch(() => {}); web.forEach((s) => { s.closeAllConnections(); s.close(); }); cleanup(); }
