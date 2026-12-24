// Déplacer une carte d'où qu'on la prenne, modifier au double-clic. Usage : node deplacer.mjs [dossier des captures]
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { instance, cleanup } from "./lib.mjs";
const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
let failed = 0, passed = 0; const errors = [];
const check = async (name, f) => { try { await f(); passed++; console.log("  ok  " + name); } catch (e) { failed++; console.log("  KO  " + name + " : " + e.message.split("\n").slice(0, 3).join(" | ")); } };
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} au lieu de ${JSON.stringify(b)}`); };
const text = (t) => ({ r: 0, d: [[t + "\n", {}]] });
try {
  const A = await instance(4641), { rpc } = A, home = (await rpc("init")).home, browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const p = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: shots ? 2 : 1 }), k = p.keyboard, w = (n = 200) => p.waitForTimeout(n);
  p.on("pageerror", (e) => errors.push(e.stack)); p.setDefaultTimeout(5000);
  let n = 0, b;
  /** Chaque essai part d'un tableau neuf, à l'échelle 1. */
  const board = async (items) => {
    b = await rpc("new_board", { title: "Essai " + ++n });
    await rpc("apply", { groups: [{ b: home, ops: [{ o: "new", id: "c" + b, v: { type: "board", ref: b, x: n * 150, y: 0 } }] }, { b, ops: Object.entries(items).map(([id, v]) => ({ o: "new", id, v })) }] });
    await p.evaluate((i) => { localStorage.setItem("last", i); localStorage.setItem("view:" + i, JSON.stringify({ x: 60, y: 40, z: 1 })); localStorage.setItem("news", "x"); }, b); await p.reload(); await p.waitForSelector("body.ready"); await w(250);
    if (await p.locator(".news-all").count()) { await p.getByText("C'est parti").click(); await w(); }
  };
  const items = async () => (await rpc("open", { id: b })).items, at = async (id) => { const v = (await items())[id]; return [v.x, v.y]; };
  const card = (id) => p.locator(`.card[data-id="${id}"]:not(.ghost)`), sel = () => p.evaluate(() => [...crea.S.sel].sort()), shot = (s) => shots && p.screenshot({ path: `${shots}/${s}.png` });
  const mid = async (l) => { const r = await l.boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const drag = async ([x, y], dx, dy, before) => { await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + dx / 2, y + dy / 2, { steps: 5 }); await p.mouse.move(x + dx, y + dy, { steps: 5 }); await before?.(); await p.mouse.up(); await w(250); };
  /** Glisse et vérifie que la carte, et elle seule, a suivi (à l'aimantation près). */
  const moves = async (id, from, dx = 0, dy = 330) => { const a = await at(id); await drag(from, dx, dy); const z = await at(id); if (Math.abs(z[0] - a[0] - dx) > 12 || Math.abs(z[1] - a[1] - dy) > 12) throw new Error(`${id} ${a} vers ${z}`); eq(await p.locator(".editing, .field:focus, .modal").count(), 0); };
  const list = { l: { type: "todo", x: 0, y: 0, w: 280, title: "Tournage" }, t1: { type: "task", in: "l", o: 1, text: text("Louer la caméra") }, t2: { type: "task", in: "l", o: 2, text: text("Appeler le décorateur") }, t3: { type: "task", in: "l", o: 3, text: text("Réserver le train") } };
  const order = async () => Object.entries(await items()).filter(([, v]) => v.in === "l").sort((x, y) => x[1].o - y[1].o).map(([i]) => i);
  await p.goto(A.url); await p.waitForSelector("body.ready");

  await check("note : par son texte, choisie ou non ; un clic ne modifie pas, un double-clic si", async () => {
    await board({ a: { type: "note", x: 0, y: 0, w: 260, text: text("Un texte au milieu de la note") } });
    const t = card("a").locator(".b"); await moves("a", await mid(t)); await moves("a", await mid(t), 300, 0);
    await p.mouse.click(...(await mid(t))); await w(500); await p.mouse.click(...(await mid(t))); await w(); eq(await p.locator(".editing").count(), 0); eq(await sel(), ["a"]);
    await p.mouse.dblclick(...(await mid(t))); await w(); eq(await p.locator(".editing").count(), 1); await k.type("X"); await w(500); if (!/X/.test((await items()).a.text.d[0][0])) throw new Error("rien de tapé");
  });
  await check("note en cours de saisie : glisser dans le texte sélectionne, glisser son bord déplace sans rien perdre", async () => {
    await board({ a: { type: "note", x: 0, y: 0, w: 260, text: text("Bonjour à tous") } });
    await card("a").locator(".b").dblclick(); await w(); await k.type("Z"); const r = await card("a").boundingBox(); await shot("saisie");
    await drag([r.x + 20, r.y + 20], 90, 0); eq(await at("a"), [0, 0]); if (!(await p.evaluate(() => String(getSelection())))) throw new Error("pas de sélection");
    await k.press("End"); await drag([r.x + 100, r.y + 3], 200, 300); const z = await at("a"); if (z[0] < 180 || z[1] < 280) throw new Error("immobile " + z);
    eq(await p.locator(".editing").count(), 1); await k.type(" suite"); await k.press("Escape"); await w(500); if (!/Z.*suite/.test((await items()).a.text.d[0][0])) throw new Error(JSON.stringify((await items()).a.text.d));
  });
  await check("note encore vide : la déplacer ne la supprime pas, même vers une colonne", async () => {
    await board({ c: { type: "column", x: 500, y: 0, title: "Idées" } }); await p.mouse.dblclick(400, 300); await w(); const id = (await sel())[0], r = await card(id).boundingBox();
    await drag([r.x + 100, r.y + 3], 0, 200); eq(await p.locator(".editing").count(), 1); const c = await card("c").boundingBox(), q = await card(id).boundingBox();
    await drag([q.x + 100, q.y + 3], c.x + 140 - q.x - 100, c.y + 90 - q.y - 3); await k.type("Arrivée"); await k.press("Escape"); await w(500); const v = (await items())[id]; eq([v.in, v.text.d[0][0].trim()], ["c", "Arrivée"]); eq(await card(id).count(), 1);
  });
  await check("liste : par le milieu d'une tâche, son titre, une case, « Ajouter une tâche », elle bouge en entier", async () => {
    await board(list); eq(await order(), ["t1", "t2", "t3"]);
    for (const s of ['[data-id="t2"] .b', ".ttitle", '[data-id="t2"] .box', ".addtask"]) { const l = card("l").locator(s); await moves("l", await mid(l), 0, 100); await moves("l", await mid(l), 400, -100); await moves("l", await mid(l), -400, 0); }
    eq(await order(), ["t1", "t2", "t3"]); const v = await items(); eq(Object.keys(v).length, 4); eq(v.t2.done, undefined); await drag(await mid(card("t2").locator(".b")), 200, 200, () => shot("liste"));
  });
  await check("liste : clic sur une tâche la choisit, sa case la coche, double-clic la modifie, puis le titre", async () => {
    await board(list); await p.mouse.click(...(await mid(card("l").locator('[data-id="t2"] .b')))); await w(); eq(await sel(), ["t2"]); await moves("l", await mid(card("t2").locator(".b")), 300, 200);
    await p.mouse.click(...(await mid(card("t1").locator(".b")))); await w(); eq(await sel(), ["t1"]); await card("t1").locator(".box").click(); await w(); eq((await items()).t1.done, true);
    await card("t3").locator(".b").dblclick(); await k.press("End"); await k.type(" demain"); await k.press("Escape"); await w(500); eq((await items()).t3.text.d[0][0].trim(), "Réserver le train demain");
    const f = card("l").locator(".ttitle"); await f.click(); eq(await p.locator(".field:focus").count(), 0); await f.dblclick(); await k.type("Montage"); await k.press("Enter"); await w(); eq((await items()).l.title, "Montage");
  });
  await check("une tâche seule : par sa poignée, pour la reclasser ou la sortir", async () => {
    await board(list); const g = card("t3").locator(".tgrip"); await card("t3").hover(); await w(); eq(await g.evaluate((x) => getComputedStyle(x).opacity), "1"); await shot("poignee");
    const a = await mid(g), z = await card("t1").boundingBox(); await drag(a, 20, z.y + 3 - a[1]); eq(await order(), ["t3", "t1", "t2"]); eq(await at("l"), [0, 0]);
    await card("t1").hover(); await drag(await mid(card("t1").locator(".tgrip")), 500, 200); eq(await order(), ["t3", "t2"]); eq(Object.values(await items()).filter((v) => v.type === "todo").length, 2);
  });
  await check("⌥ glisser une tâche copie toute la liste", async () => {
    await board(list); await k.down("Alt"); await drag(await mid(card("t2").locator(".b")), 400, 100); await k.up("Alt"); await w(); const v = Object.values(await items()); eq([v.filter((x) => x.type === "todo").length, v.filter((x) => x.type === "task").length], [2, 6]);
  });
  await check("colonne : par son titre et son bouton ; ses cartes sortent toujours une par une", async () => {
    await board({ c: { type: "column", x: 0, y: 0, title: "Idées" }, a: { type: "note", in: "c", o: 1, text: text("Dedans") }, ...Object.fromEntries(Object.entries(list).map(([i, v]) => [i, i === "l" ? { type: "todo", in: "c", o: 2 } : v])) });
    for (const s of [".chead .field", ".fold"]) { await moves("c", await mid(card("c").locator(s)), 300, 100); await moves("c", await mid(card("c").locator(s)), -300, -100); } eq((await items()).c.fold, undefined);
    await drag(await mid(card("t2").locator(".b")), 500, 100); let v = await items(); eq([v.l.in, v.t2.in, v.a.in], [undefined, "l", "c"]); await drag(await mid(card("a").locator(".b")), 500, -40); v = await items(); eq([v.a.in, v.c.x], [undefined, 0]);
    await card("c").locator(".chead .field").dblclick(); await k.type("Pistes"); await k.press("Enter"); await w(); eq((await items()).c.title, "Pistes");
  });
  await check("tableur : par une cellule tant qu'il n'est pas actif, puis par ses en-têtes", async () => {
    await board({ t: { type: "table", x: 60, y: 60, "r:a": { o: 0 }, "r:b": { o: 1 }, "k:x": { o: 0, w: 120 }, "k:y": { o: 1, w: 120 }, "c:b:x": { v: "bas" } } }); const td = (r, c) => p.locator(`td[data-r="${r}"][data-c="${c}"]`);
    await moves("t", await mid(td(1, 0)), 200, 100); await moves("t", await mid(td(1, 0)), 0, 100); eq(await p.evaluate(() => document.querySelectorAll("td.at").length), 0);
    await td(0, 0).click(); await w(); await drag(await mid(td(0, 0)), 120, 32); eq(await p.locator("td.in").count(), 4); await moves("t", await mid(p.locator("th[data-col='1']")), 100, 100);
    await k.press("Escape"); await p.mouse.click(1200, 700); await td(1, 0).dblclick(); await w(); eq(await p.locator(".cellin").count(), 1); await k.type("!"); await k.press("Enter"); await w(300); eq((await items()).t["c:b:x"].v, "bas!");
  });
  await check("lien, couleur, lieu : par leur texte, leurs boutons et leurs champs, sans les déclencher", async () => {
    await board({ u: { type: "link", x: 0, y: 0, url: "https://example.com/page", title: "Une page" }, v: { type: "link", x: 400, y: 0 }, s: { type: "swatch", x: 800, y: 0, hex: "#336699", title: "Bleu" }, m: { type: "map", x: 0, y: 250 } }); await p.evaluate(() => { window.open = () => { window.ouvert = 1; return null; }; });
    await moves("u", await mid(card("u").locator("a")), 0, 450); await moves("v", await mid(card("v").locator(".field")), 0, 300); await moves("s", await mid(card("s").locator(".field")), 0, 300); await moves("s", await mid(card("s").locator(".sw span")), 0, 100); await moves("m", await mid(card("m").locator(".field")), 0, 100); eq(await p.evaluate(() => window.ouvert), undefined);
    await card("v").locator(".field").click(); eq(await p.locator(".field:focus").count(), 1); await k.type("example.org"); eq(await card("v").locator(".field").inputValue(), "example.org");
  });
  await check("commentaire : par un message et par sa zone de saisie, qui s'ouvre toujours au clic", async () => {
    await board({ q: { type: "comment", x: 0, y: 0 }, m1: { type: "msg", in: "q", o: 1, at: 1, text: text("Bonne piste") } }); await moves("q", await mid(card("m1").locator(".b"))); await moves("q", await mid(card("q").locator(".composer")), 300, 0); await card("q").locator(".composer").click(); eq(await p.locator(".composer.live").count(), 1);
  });
  await check("carte verrouillée : ne bouge pas", async () => { await board({ a: { type: "note", x: 0, y: 0, w: 260, lock: true, text: text("Fixe") } }); await drag(await mid(card("a").locator(".b")), 200, 200); eq(await at("a"), [0, 0]); });
  await check("aucune erreur JavaScript", () => eq(errors, []));
  await browser.close();
} catch (e) { failed++; console.log("ARRÊT " + e.stack); }
cleanup(); console.log(`${passed} réussis, ${failed} en échec`); process.exit(failed ? 1 : 0);
