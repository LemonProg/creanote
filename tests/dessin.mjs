// Formes, et gomme dans les dessins de Claude. Usage : node dessin.mjs [dossier des captures]
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { instance, cleanup } from "./lib.mjs";
const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
let failed = 0, passed = 0; const errors = [];
const check = async (name, f) => { try { await f(); passed++; console.log("  ok  " + name); } catch (e) { failed++; console.log("  KO  " + name + " : " + e.message.split("\n").slice(0, 3).join(" | ")); } };
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} au lieu de ${JSON.stringify(b)}`); };
// Un fond, une grille, une main par-dessus, un groupe déplacé, un dégradé et du texte.
const SVG = `<svg viewBox="0 0 1600 900"><defs><linearGradient id="app"><stop offset="0" stop-color="#b4bfc8"/><stop offset="1" stop-color="#8fa3b3"/></linearGradient></defs>
<rect id="fond" width="1600" height="900" fill="#cdd4da"/><circle id="rond" cx="1400" cy="450" r="150" fill="url(#app)"/><path id="ligne" d="M200 300H1000" stroke="#536373" stroke-width="40" fill="none"/>
<g transform="translate(500 100)"><path id="main" d="M0 0L200 0 400 500 200 500Z" fill="#dcb595"/></g><text id="texte" x="100" y="800" font-size="80" fill="#222">Morpion <tspan>final</tspan></text></svg>`;
try {
  const A = await instance(4651), { rpc } = A, home = (await rpc("init")).home, browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const p = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: shots ? 2 : 1 }), k = p.keyboard, w = (n = 200) => p.waitForTimeout(n);
  p.on("pageerror", (e) => errors.push(e.stack)); p.setDefaultTimeout(5000);
  const first = await rpc("drawing_save", { svg: SVG });
  let n = 0, b;
  const board = async (items) => {
    b = await rpc("new_board", { title: "Essai " + ++n });
    await rpc("apply", { groups: [{ b: home, ops: [{ o: "new", id: "c" + b, v: { type: "board", ref: b, x: n * 150, y: 0 } }] }, { b, ops: Object.entries(items).map(([id, v]) => ({ o: "new", id, v })) }] });
    await p.evaluate((i) => { localStorage.setItem("last", i); localStorage.setItem("view:" + i, JSON.stringify({ x: 60, y: 40, z: 1 })); }, b); await p.reload(); await p.waitForSelector("body.ready"); await w(250);
    if (await p.locator(".news-all").count()) { await p.getByText("C'est parti").click(); await w(); }
  };
  const items = async () => (await rpc("open", { id: b })).items, shot = (s) => shots && p.screenshot({ path: `${shots}/${s}.png` });
  const strokes = (v) => Object.entries(v).filter(([x]) => x.startsWith("s:")).map(([, s]) => s).sort((x, y) => x.t - y.t);
  const drag = async (x, y, X, Y) => { await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move((x + X) / 2, (y + Y) / 2, { steps: 4 }); await p.mouse.move(X, Y, { steps: 4 }); await p.mouse.up(); await w(60); };
  const tool = (t) => p.locator(`.drawbar [title^="${t}"]`).click();
  const image = (more = {}) => ({ i: { type: "image", x: 0, y: 0, w: 320, mime: "image/svg+xml", name: "Plan.svg", nw: 1600, nh: 900, ...first, ...more } });
  /** Ouvre le dessin, et rend de quoi viser en unités du dessin. */
  const draw = async () => {
    await p.locator(".world .picture").dblclick(); await w(300); await p.locator(".drawbar").getByText("Dessiner").click(); await p.waitForSelector(".vector", { state: "attached" });
    const r = await p.locator(".shot .full").boundingBox(); return (x, y) => [r.x + (x / 1600) * r.width, r.y + (y / 900) * r.height];
  };
  const click = async (at) => { await p.mouse.move(...at); await w(40); await p.mouse.down(); await p.mouse.up(); await w(60); };
  const finish = async () => { await p.locator(".drawbar .primary").click(); await w(400); };
  const left = async () => { const t = await rpc("drawing", { hash: (await items()).i.file }); return ["fond", "rond", "ligne", "main", "texte"].filter((x) => t.includes(`id="${x}"`)); };
  await p.goto(A.url); await p.waitForSelector("body.ready");

  await check("chaque forme se trace, vide ou pleine, et se retrouve sur le tableau", async () => {
    await board({}); await k.press("Shift+D"); await w();
    for (const [i, t] of ["Ligne", "Flèche", "Rectangle", "Ellipse", "Triangle", "Étoile"].entries()) { await tool(t); await drag(150 + i * 170, 200, 270 + i * 170, 300); }
    await tool("Forme pleine"); for (const [i, t] of ["r", "o", "t", "s"].entries()) { await k.press(t); await p.locator(".drawbar .pen").nth(i + 1).click(); await drag(270 + i * 170, 400, 150 + i * 170, 500); }
    await shot("formes"); await k.press("Escape"); await w(300); await shot("formes-tableau");
    const v = Object.values(await items()).find((x) => x.type === "ink"), s = strokes(v); eq(s.map((x) => x.k), ["line", "arrow", "rect", "oval", "tri", "star", "rect", "oval", "tri", "star"]); eq(s.map((x) => !!x.f), [0, 0, 0, 0, 0, 0, 1, 1, 1, 1].map(Boolean));
    eq(await p.locator(".world .strokes path").count(), 10); for (const q of s.flatMap((x) => x.p.split(";"))) { const [x, y] = q.split(",").map((z) => +z / 10); if (!(x >= 0 && y >= 0 && x <= v.sw && y <= v.sh)) throw new Error("hors du cadre " + q); }
  });
  await check("⇧ donne un cercle et une ligne droite ; un simple clic ne pose rien ; annuler et rétablir", async () => {
    await board({}); await k.press("Shift+D"); await w(); await k.press("o"); await k.down("Shift"); await drag(300, 200, 500, 260); await k.press("l"); await drag(300, 500, 600, 520); await k.up("Shift"); await click([700, 400]);
    const n = () => p.locator(".drawing path").count(); eq(await n(), 2); await tool("Annuler"); eq(await n(), 1); await tool("Rétablir"); eq(await n(), 2); await k.press("Escape"); await w(300);
    const [o, l] = strokes(Object.values(await items()).find((x) => x.type === "ink")), P = (s) => s.p.split(";").map((q) => q.split(",").map(Number)), X = P(o).map((q) => q[0]), Y = P(o).map((q) => q[1]);
    if (Math.abs(Math.max(...X) - Math.min(...X) - (Math.max(...Y) - Math.min(...Y))) > 2) throw new Error("pas un cercle"); eq(P(l)[0][1], P(l)[1][1]);
  });
  await check("gomme : une forme vide s'efface par son trait, pas par son centre", async () => {
    await board({}); await k.press("Shift+D"); await w(); await k.press("r"); await drag(300, 200, 500, 400); await k.press("e"); await click([400, 300]); eq(await p.locator(".drawing path").count(), 1); await drag(380, 150, 380, 250); eq(await p.locator(".drawing path").count(), 0); await k.press("Escape");
  });
  await check("dessin de Claude : la gomme efface l'élément visé, pas ce qu'il cache ; un seul ⌘Z le rend", async () => {
    await board(image()); const at = await draw(); await tool("Gomme"); await p.mouse.move(...at(800, 400)); await w(60); await shot("gomme-avant"); await click(at(700, 300)); await shot("gomme-apres"); await finish();
    eq(await left(), ["fond", "rond", "ligne", "texte"]); eq(await p.locator(".shot img").count(), 1); await shot("gomme-enregistre"); await k.press("Escape"); await w(); await k.press("Control+z"); await w(400); eq((await items()).i.file, first.file);
  });
  await check("dessin de Claude : en glissant, tout sauf le fond ; le fond d'un clic ; annuler rend un élément", async () => {
    await board(image()); const at = await draw(); await tool("Gomme"); await drag(...at(100, 100), ...at(1400, 450)); await click(at(150, 780)); await click(at(1500, 850)); await tool("Annuler"); await w(100); await finish();
    const l = await left(); if (!l.includes("fond") || l.includes("texte") || l.includes("rond") || l.includes("main")) throw new Error(l); 
    await board(image()); const to = await draw(); await tool("Gomme"); await click(to(1500, 850)); await finish(); eq(await left(), ["rond", "ligne", "main", "texte"]);
  });
  await check("un trait posé sur le dessin s'efface sans toucher au dessin, et une forme s'y ajoute", async () => {
    await board(image()); const at = await draw(); await k.press("f"); await drag(...at(600, 700), ...at(900, 700)); await k.press("e"); await drag(...at(750, 700), ...at(800, 400)); eq(await p.locator(".drawing path").count(), 0); await k.press("r"); await drag(...at(100, 100), ...at(300, 250)); await finish();
    const v = (await items()).i; eq(v.file, first.file); eq(strokes(v).map((s) => s.k), ["rect"]);
  });
  await check("dessin pivoté et recadré : la gomme vise juste ; quitter le tableau enregistre au bon endroit", async () => {
    await board(image({ rot: 180, crop: { x: 0, y: 0, w: 0.6, h: 1 } })); const at = await draw(); await tool("Gomme"); await click(at(1600 - 1400, 450)); await shot("pivote");
    await p.evaluate(() => document.querySelector("button.crumb").click()); await w(600); eq(await p.evaluate(() => crea.S.board.id), home); eq(await left(), ["fond", "ligne", "main", "texte"]);
  });
  await check("un dessin piégé n'est jamais affiché dans la page", async () => {
    for (const bad of ["<svg viewBox='0 0 9 9'><script>1</script></svg>", "<svg viewBox='0 0 9 9' onload='x()'/>"]) { let ok = 0; try { await rpc("drawing_save", { svg: bad }); ok = 1; } catch {} eq(ok, 0); }
    const f = await (await fetch(A.url + "/bytes/add_file?name=x.svg", { method: "POST", body: "<svg viewBox='0 0 9 9'><script>1</script></svg>" })).json(); let ok = 0; try { await rpc("drawing", { hash: f.ok.file }); ok = 1; } catch {} eq(ok, 0);
  });
  eq(errors, []); await browser.close();
} catch (e) { failed++; console.log(e); } finally { cleanup(); }
console.log(`${passed} réussis, ${failed} échoués`); process.exit(failed ? 1 : 0);
