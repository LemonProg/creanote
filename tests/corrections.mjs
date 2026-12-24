// Défauts corrigés dans l'interface, un essai par défaut. Usage : node corrections.mjs
import { chromium } from "playwright-core";
import { instance, cleanup, until } from "./lib.mjs";

let failed = 0, passed = 0;
const errors = [];
const check = async (name, f) => {
  try { await f(); passed++; console.log("  ok  " + name); }
  catch (e) { failed++; console.log("  KO  " + name + " : " + e.message.split("\n").slice(0, 3).join(" | ")); }
};
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} au lieu de ${JSON.stringify(b)}`); };

try {
  const A = await instance(4631), { rpc } = A;
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const p = await (await browser.newContext({ viewport: { width: 1360, height: 860 } })).newPage(), k = p.keyboard, w = (ms = 150) => p.waitForTimeout(ms);
  p.setDefaultTimeout(5000);
  p.on("pageerror", (e) => errors.push(e.stack));
  const home = (await rpc("init")).home;
  const board = async (title, items) => {
    const id = await rpc("new_board", { title });
    await rpc("apply", { groups: [{ b: home, ops: [{ o: "new", id: "c" + id, v: { type: "board", ref: id, x: 0, y: 0 } }] }, { b: id, ops: Object.entries(items).map(([i, v]) => ({ o: "new", id: i, v })) }] });
    return id;
  };
  const go = async (id) => { await p.evaluate((i) => localStorage.setItem("last", i), id); await p.reload(); await p.waitForSelector("body.ready"); await w(); };
  const items = async (b) => (await rpc("open", { id: b })).items;
  /** Une modification venue d'ailleurs, sans passer par l'écran. */
  const outside = (b, ops) => rpc("apply", { groups: [{ b, ops }] });
  const table = { type: "table", x: 0, y: 0, "r:a": { o: 0 }, "r:b": { o: 1 }, "k:x": { o: 0, w: 120 }, "k:y": { o: 1, w: 120 }, "c:b:x": { v: "bas" } };
  const td = (r, c) => p.locator(`td[data-r="${r}"][data-c="${c}"]`);
  await p.goto(A.url); await p.waitForSelector("body.ready");

  await check("deux ouvertures qui se croisent : l'écran et les données restent d'accord", async () => {
    const un = await board("Un", { n1: { type: "note", text: "un", x: 0, y: 0 } }), deux = await board("Deux", { n2: { type: "note", text: "deux", x: 0, y: 0 } });
    await go(home);
    // La première réponse arrive après la seconde.
    let first = true;
    await p.route("**/rpc/open", async (r) => { const res = await r.fetch(); if (first) { first = false; await new Promise((x) => setTimeout(x, 500)); } await r.fulfill({ response: res }); });
    await p.evaluate(([a, b]) => { for (const i of [a, b]) document.querySelector(`.card[data-id="c${i}"] .tile`).dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); }, [un, deux]);
    await w(900); await p.unroute("**/rpc/open");
    const title = await p.locator(".crumb.now").innerText(), shown = await p.evaluate(() => [crea.S.board.meta.title, ...document.querySelectorAll(".world .card")].map((x) => x.dataset?.id ?? x));
    eq(shown, [title, title === "Un" ? "n1" : "n2"]);
  });
  await check("dessin en cours gardé, dans le bon tableau, quand on en ouvre un autre", async () => {
    const b = await board("Dessin", { s: { type: "sketch", x: 0, y: 0 } });
    await go(b); await p.locator(".world .card[data-type=sketch]").dblclick(); await w();
    const s = await p.locator(".sheet.big").boundingBox();
    await p.mouse.move(s.x + 50, s.y + 50); await p.mouse.down(); await p.mouse.move(s.x + 200, s.y + 150, { steps: 5 }); await p.mouse.up();
    await p.evaluate(() => document.querySelector("button.crumb").click()); await w(400);
    eq(await p.evaluate(() => crea.S.board.id), home);
    eq(Object.keys((await items(b)).s).filter((x) => x.startsWith("s:")).length, 1);
  });
  await check("tableur supprimé ailleurs : le clavier ne tombe plus en erreur", async () => {
    const b = await board("Tableur", { t: table });
    await go(b); await td(1, 0).click(); await outside(b, [{ o: "del", id: "t" }]); await w(300);
    await k.press("ArrowDown"); await k.type("x"); await w(); eq(errors, []);
  });
  await check("ligne ajoutée au-dessus pendant la saisie : le texte va dans la bonne cellule", async () => {
    const b = await board("Tableur 2", { t2: table });
    await go(b); await td(1, 0).click(); await k.press("Enter"); await k.type(" suite");
    await outside(b, [{ o: "set", id: "t2", k: "r:n", v: { o: -1 } }]); await w(300);
    await k.type("!"); await k.press("Enter"); await w(300);
    eq((await items(b)).t2["c:b:x"].v, "bas suite!");
    eq(Object.keys((await items(b)).t2).filter((x) => x.startsWith("c:")), ["c:b:x"]);
  });
  await check("enregistrement refusé : l'écran revient à ce qui est enregistré", async () => {
    const b = await board("Refus", { n3: { type: "swatch", hex: "#112233", x: 0, y: 0 } });
    await go(b); await p.route("**/rpc/apply", (r) => r.fulfill({ json: { err: "disque plein" } }));
    await p.locator(".world .card").click(); await k.press("ArrowRight"); await p.locator(".toast", { hasText: "disque plein" }).waitFor();
    await until("retour", () => p.evaluate(() => crea.S.board.items.get("n3").x === 0)); await p.unroute("**/rpc/apply");
  });
  await check("ajouter plusieurs fichiers ne referme pas « À trier »", async () => {
    const b = await board("Fichiers", {}); await go(b);
    const add = () => p.evaluate(() => { const d = new DataTransfer(); for (const n of ["a.txt", "b.txt"]) d.items.add(new File([n], n)); const i = [...document.querySelectorAll(".tool")].find((x) => x.textContent === "Fichier"); const old = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { this.files = d.files; this.dispatchEvent(new Event("change")); }; i.click(); HTMLInputElement.prototype.click = old; });
    for (const n of [2, 4]) { await add(); await until("fichiers", async () => (await p.locator(".side .card").count()) === n); }
  });
  await check("un modèle ne laisse pas de copie introuvable", async () => {
    const m = await board("Mon modèle", { nm: { type: "note", text: "contenu du modèle", x: 0, y: 0 } }); await outside(m, [{ o: "meta", k: "tpl", v: true }]);
    const b = await board("Depuis un modèle", {}); await go(b);
    await p.getByText("Partir d'un modèle").click(); await p.locator(".tpl", { hasText: "Mon modèle" }).click();
    await until("cartes", async () => Object.keys(await items(b)).length === 1);
    eq((await rpc("search", { q: "" })).boards.filter((x) => x.title === "Mon modèle").length, 1);
    eq((await rpc("search", { q: "contenu du" })).items.length, 2); eq(Object.keys(await items(m)).length, 1);
  });
  await check("aucune erreur JavaScript", () => eq(errors, []));
  await browser.close();
} catch (e) { failed++; console.log("ARRÊT " + e.stack); }
cleanup(); console.log(`${passed} réussis, ${failed} en échec`); process.exit(failed ? 1 : 0);
