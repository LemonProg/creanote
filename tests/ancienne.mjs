// Compatibilité avec une version déjà installée : mêmes données après la mise à jour, partage entre les deux.
// Usage : ANCIENNE=<dépôt de l'ancienne version, déjà construit>/ node ancienne.mjs [dossiers de données de cette version]
import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { chromium } from "playwright-core";
import { relay, instance, until, cleanup, sleep, tmp } from "./lib.mjs";
const old = process.env.ANCIENNE;
if (!old) { console.log("  --  ANCIENNE absente, essai sauté"); process.exit(0); }
const vieille = (port, dir) => instance(port, dir, old + "target/debug/creanote-dev", old + "ui/dist");
const apply = (x, b, ops) => x.rpc("apply", { groups: [{ b, ops }] });
const items = async (x, b) => (await x.rpc("open", { id: b })).items;
const step = (t) => console.log("  ok  " + t);
// Tout ce que contient une base, tableau par tableau, en suivant les tuiles.
async function dump(x) {
  const out = {}, todo = [(await x.rpc("init")).home];
  while (todo.length) { const id = todo.pop(); if (out[id]) continue; const b = await x.rpc("open", { id }); out[id] = { title: b.title, items: b.items }; for (const v of Object.values(b.items)) if (v.ref) todo.push(v.ref); }
  return out;
}
let browser, failed = 0;
try {
  // Un projet plus riche, fait par l'ancienne version : tous les types, une corbeille, un fichier, un sous-tableau.
  const riche = tmp(), o = await vieille(7750, riche), home = (await o.rpc("init")).home, sous = await o.rpc("new_board", { title: "Sous-tableau", meta: { color: "menthe" } });
  const f = (await (await fetch(`${o.url}/bytes/add_file?name=notes.txt`, { method: "POST", body: Buffer.alloc(300_000, "crea") })).json()).ok;
  const cartes = { t: { type: "board", ref: sous }, n: { type: "note", color: "jaune", text: { d: [["Titre", {}], ["\n", { k: "h1" }], ["gras", { b: true }], ["\n", { k: "ul" }]] } }, c: { type: "column", title: "Colonne" }, r: { type: "note", in: "c", o: 1, text: "rangée" }, l: { type: "todo", title: "Liste" }, k: { type: "task", in: "l", o: 1, text: "à faire", due: "2026-12-01" }, k2: { type: "task", in: "l", o: 2, text: "fait", done: true }, s: { type: "swatch", hex: "#c8553d" }, u: { type: "link", url: "https://exemple.fr", title: "Exemple" }, d: { type: "doc", title: "Doc", text: "long texte" }, g: { type: "table", title: "Tableur" }, f: { type: "file", ...f }, z: { type: "line", a: { id: "n", x: 0, y: 0 }, b: { id: "s", x: 0, y: 0 } }, x: { type: "note", text: "jetée", del: 1766500000000 } };
  await apply(o, home, Object.entries(cartes).map(([id, v], i) => ({ o: "new", id, v: { x: (i % 5) * 300, y: Math.floor(i / 5) * 300, z: i, ...v } })));
  await apply(o, sous, [{ o: "new", id: "m", v: { type: "note", x: 0, y: 0, text: "dedans" } }]); await sleep(1200); o.stop(); await sleep(300);
  // --- Mise à jour sur place, puis retour en arrière ---
  for (const src of [riche, new URL("echantillon", import.meta.url).pathname, ...process.argv.slice(2)]) {
    const dir = tmp(); cpSync(src, dir, { recursive: true });
    const a = await vieille(7751, dir), before = await dump(a); a.stop(); await sleep(300);
    const b = await instance(7752, dir); assert.deepEqual(await dump(b), before);
    for (const t of Object.values(before)) for (const v of Object.values(t.items)) if (v.file) assert.ok((await fetch(`${b.url}/file/${v.file}`)).ok);
    await sleep(600); b.stop(); await sleep(300);
    const c = await vieille(7751, dir); assert.deepEqual(await dump(c), before); c.stop(); await sleep(200);
    step(`données intactes après la mise à jour et au retour : ${Object.keys(before).length} tableaux, ${Object.values(before).reduce((n, t) => n + Object.keys(t.items).length, 0)} éléments`);
  }

  // --- Partage entre les deux versions ---
  const [r, neuf, vieux] = await Promise.all([relay(8799), instance(7753), vieille(7754)]);
  await neuf.rpc("me", { name: "Neuf", color: "#a00" }); await vieux.rpc("me", { name: "Vieux", color: "#00a" });
  await neuf.rpc("relay", { url: r, key: "cle-test" });
  const T = await neuf.rpc("new_board", { title: "Commun" });
  await apply(neuf, T, [
    { o: "new", id: "g1", v: { type: "note", x: 100, y: 100, z: 1, text: "un", grp: "G" } }, { o: "new", id: "g2", v: { type: "note", x: 400, y: 100, z: 2, text: "deux", grp: "G" } },
    { o: "new", id: "l", v: { type: "todo", title: "Courses", x: 100, y: 300, z: 3 } }, { o: "new", id: "k", v: { type: "task", in: "l", o: 1, text: "Pain", due: "2026-12-24", rep: "week" } }]);
  const sh = await neuf.rpc("share", { b: T }); await vieux.rpc("join", { link: sh.editor });
  await until("reçu par l'ancienne", async () => (await items(vieux, T)).k);
  assert.deepEqual(await items(vieux, T), await items(neuf, T)); step("l'ancienne version reçoit tout");

  browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const errors = [], open = async (x) => { const p = await browser.newPage(); p.setDefaultTimeout(6000); p.on("pageerror", (e) => errors.push(e.stack)); await p.goto(x.url); await p.waitForSelector("body.ready"); await sleep(300); const m = p.getByText("C'est parti"); if (await m.count()) await m.click(); await x.rpc("show", {}).catch(() => {}); return p; };
  const p = await open(vieux); await p.locator(".world .card[data-type=board] .tile").first().dblclick(); await p.getByText("Pain").waitFor();
  assert.equal(await p.getByText("un", { exact: true }).count(), 1);
  // Chez l'ancien : déplacer une carte du groupe et cocher la tâche répétée.
  const box = await p.getByText("deux", { exact: true }).boundingBox(); await p.mouse.move(box.x + 5, box.y + 5); await p.mouse.down(); await p.mouse.move(box.x + 105, box.y + 65, { steps: 6 }); await p.mouse.up();
  await until("déplacement reçu par la nouvelle", async () => (await items(neuf, T)).g2.x !== 400);
  const now = await items(neuf, T); assert.equal(now.g2.grp, "G"); assert.equal(now.k.rep, "week"); assert.equal(now.g1.x, 100);
  await apply(vieux, T, [{ o: "new", id: "v", v: { type: "note", x: 100, y: 600, z: 4, text: "du vieux" } }]);
  await until("carte de l'ancienne reçue", async () => (await items(neuf, T)).v);
  await apply(neuf, T, [{ o: "set", id: "v", k: "color", v: "jaune" }]); await until("couleur reçue par l'ancienne", async () => (await items(vieux, T)).v.color === "jaune");
  assert.deepEqual(await items(vieux, T), await items(neuf, T)); assert.deepEqual(errors, []);
  step("modifications dans les deux sens, groupes et répétitions conservés, aucune erreur chez l'ancien");
} catch (e) { failed = 1; console.log("ARRÊT", e.stack); }
await browser?.close(); cleanup(); process.exit(failed);
