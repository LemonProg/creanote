// Fonctions de la 0.1.5, dans un vrai navigateur. Usage : node nouveautes.mjs [dossier des captures]
import { chromium } from "playwright-core";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { instance, cleanup, until } from "./lib.mjs";
const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
let failed = 0, passed = 0; const errors = [];
const check = async (name, f) => { try { await f(); passed++; console.log("  ok  " + name); } catch (e) { failed++; console.log("  KO  " + name + " : " + e.message.split("\n").slice(0, 3).join(" | ")); } };
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} au lieu de ${JSON.stringify(b)}`); };
const text = (t) => ({ r: 0, d: [[t + "\n", {}]] }), day = 864e5;
try {
  const A = await instance(4631), B = await instance(4632), { home } = await A.rpc("init");
  const apply = (b, ops) => A.rpc("apply", { groups: [{ b, ops }] }), mk = (id, v) => ({ o: "new", id, v });
  const film = await A.rpc("new_board", { title: "Film" }), pub = await A.rpc("new_board", { title: "Publicité" });
  await apply(home, [mk("cfilm", { type: "board", ref: film, x: 0, y: 0 }), mk("cpub", { type: "board", ref: pub, x: 200, y: 0 })]);
  const noon = new Date(); noon.setHours(0, 0, 0, 0);
  await apply(film, [mk("liste", { type: "todo", x: 40, y: 40, w: 280, title: "Tournage" }), mk("t1", { type: "task", in: "liste", o: 1, text: text("Louer la caméra"), due: +noon - 2 * day }), mk("t2", { type: "task", in: "liste", o: 2, text: text("Appeler le décorateur") }),
    mk("n1", { type: "note", x: 400, y: 40, w: 260, text: text("Un") }), mk("n2", { type: "note", x: 700, y: 40, w: 260, text: text("Deux") }), mk("n3", { type: "note", x: 700, y: 240, w: 260, text: text("Seule") })]);
  await apply(pub, [mk("l2", { type: "todo", x: 0, y: 0 }), mk("t3", { type: "task", in: "l2", o: 1, text: text("Envoyer la facture"), due: +noon, rep: "m" }), mk("l3", { type: "todo", x: 0, y: 300, del: 1 }), mk("t4", { type: "task", in: "l3", o: 1, text: text("Jetée") })]);
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const open = async (inst, size = { width: 1360, height: 860 }) => { const p = await browser.newPage({ viewport: size, deviceScaleFactor: shots ? 2 : 1 }); p.on("pageerror", (e) => errors.push(e.stack)); p.setDefaultTimeout(5000); p.on("filechooser", () => {}); // écouter dès l'ouverture : sinon l'écoute commence parfois après le clic
     await p.goto(inst.url); await p.waitForSelector("body.ready"); return p; };
  const p = await open(A), k = p.keyboard, w = (n = 200) => p.waitForTimeout(n), shot = (n) => shots && p.screenshot({ path: `${shots}/${n}.png` });
  const items = async (b) => (await A.rpc("open", { id: b })).items, here = () => p.locator(".crumb.now").innerText(), card = (id) => p.locator(`.world .card[data-id="${id}"]`), pick = (...ids) => p.evaluate((l) => crea.C.pick(l), ids), sel = () => p.evaluate(() => [...crea.S.sel].sort());
  const palette = async (q) => { await k.press("Control+k"); await k.type(q); await w(350); };

  await check("nouveautés montrées une seule fois après la mise à jour", async () => {
    await p.locator(".modal.news-all").waitFor(); await shot("nouveautes"); await p.getByText("C'est parti").click(); await p.reload(); await p.waitForSelector("body.ready"); await w(400); eq(await p.locator(".modal").count(), 0);
  });
  await check("première installation : pas de nouveautés", async () => { const q = await open(B); await q.waitForTimeout(400); eq(await q.locator(".modal").count(), 0); await q.close(); });
  await check("mes tâches : tous les tableaux, retards d'abord, corbeille ignorée", async () => {
    await k.press("t"); await p.locator(".taskrow").first().waitFor(); await shot("taches");
    eq(await p.locator(".taskrow b").allInnerTexts(), ["Louer la caméra", "Envoyer la facture", "Appeler le décorateur"]); eq(await p.locator(".tasks-all header small").innerText(), "3 à faire, 1 en retard");
  });
  await check("terminer d'ici une tâche répétée d'un autre tableau", async () => {
    await p.locator('[data-task="t3"] .box').click(); await until("suivante", async () => Object.values(await items(pub)).filter((v) => v.type === "task" && v.in === "l2").length === 2);
    const l = Object.values(await items(pub)).filter((v) => v.type === "task" && v.in === "l2"), next = l.find((v) => !v.done); eq([l.length, next.text.d[0][0]], [2, "Envoyer la facture\n"]); if (!(next.due > +noon + 27 * day && next.due < +noon + 32 * day)) throw new Error("échéance " + new Date(next.due));
    eq((await items(pub)).t3.done, true); await p.getByText("Faites cette semaine").click(); eq(await p.locator(".taskrow b").allInnerTexts(), ["Envoyer la facture"]); await p.getByText("À faire", { exact: true }).click();
  });
  await check("cliquer une tâche ouvre son tableau", async () => { await p.locator('[data-task="t1"] .res').click(); await w(500); eq(await here(), "Film"); eq(await p.locator(".modal").count(), 0); });
  await check("répéter depuis Échéance, cocher sur le tableau, tout annuler d'un ⌘Z", async () => {
    await pick("t2"); await p.locator(".tool.opt", { hasText: "Échéance" }).click(); await p.getByText("Aujourd'hui", { exact: true }).click(); await p.locator("select[aria-label=Répéter]").selectOption("w"); await shot("repeter"); await p.locator(".pop .primary").click(); await w();
    await card("liste").locator('[data-id="t2"] .box').click(); await w(300); const next = Object.values(await items(film)).filter((v) => v.type === "task" && !v.done && v.rep === "w"); eq([next.length, Math.round((next[0].due - +noon) / day)], [1, 7]); eq(await card("liste").locator(".done-count").innerText(), "1/3"); await shot("liste");
    await pick(); await k.press("Control+z"); await w(300); const v = await items(film); eq([v.t2.done, v.t2.rep, Object.values(v).filter((x) => x.type === "task").length], [undefined, "w", 2]);
  });
  await check("décocher ne crée rien", async () => { const box = card("liste").locator('[data-id="t1"] .box'); await box.click(); await w(); await box.click(); await w(300); const v = await items(film); eq([v.t1.done, Object.values(v).filter((x) => x.type === "task").length], [undefined, 2]); });
  await check("favoris en tête de la recherche", async () => {
    await p.locator(".fav").click(); await k.press("Control+k"); await p.locator(".results h4").first().waitFor(); await w(); eq(await p.locator(".results h4").first().innerText(), "Favoris"); eq(await p.locator(".results .res b").first().innerText(), "Film"); await shot("recherche"); await k.press("Escape");
  });
  await check("actions au clavier, sans accent", async () => { await palette("theme"); await shot("actions"); await k.press("Enter"); await w(); eq(await p.evaluate(() => document.documentElement.dataset.theme), "dark"); await k.press("Control+k"); await w(); await k.type("clair"); await k.press("Enter"); await w(300); eq(await p.evaluate(() => document.documentElement.dataset.theme), "light"); await palette("sombre"); await k.press("Enter"); await w(); eq(await p.evaluate(() => document.documentElement.dataset.theme), "dark"); await palette("mode sombre"); await k.press("Enter"); await w(); eq(await p.evaluate(() => document.documentElement.dataset.theme), "light"); });
  await check("groupe : sélection et déplacement ensemble, puis une carte seule", async () => {
    await pick("n1", "n2"); await k.press("Control+g"); await w(); await pick(); const a = await card("n1").boundingBox(); await p.mouse.click(a.x + 60, a.y + 15); await w(); eq(await sel(), ["n1", "n2"]); eq(await p.locator(".editing").count(), 0); await shot("groupe");
    await p.mouse.move(a.x + 60, a.y + 15); await p.mouse.down(); await p.mouse.move(a.x + 100, a.y + 200, { steps: 6 }); await p.mouse.move(a.x + 120, a.y + 315, { steps: 6 }); await p.mouse.up(); await w(300);
    const v = await items(film); if (!(v.n1.y > 250)) throw new Error("n1 immobile"); eq(v.n2.x - v.n1.x, 300); eq(v.n2.y, v.n1.y); eq(v.n3.y, 240);
    const b = await card("n1").boundingBox(); await p.mouse.click(b.x + 60, b.y + 15); await w(400); eq(await sel(), ["n1"]); await k.press("Escape"); await w();
  });
  await check("dupliquer un groupe en fait un autre, dissocier défait", async () => {
    await pick("n1", "n2"); await k.press("Control+d"); await w(400); const s = await sel(), v = await items(film); eq(s.length, 2); eq(v[s[0]].grp, v[s[1]].grp); if (v[s[0]].grp === v.n1.grp) throw new Error("même groupe"); await k.press("Delete"); await w();
    await pick("n1", "n2"); await k.press("Control+Shift+g"); await w(300); eq((await items(film)).n1.grp, undefined);
  });
  await check("note vers liste de tâches, et retour", async () => {
    await apply(film, [mk("conv", { type: "note", x: 40, y: 420, w: 260, color: "jaune", text: { d: [["Courses", {}], ["\n", { k: "h2" }], ["Pain", { b: true }], [" complet\n\nLait", {}], ["\n", { k: "check", dn: true }]] } }), mk("lien", { type: "line", a: { id: "conv", x: 0, y: 0 }, b: { id: "n1", x: 0, y: 0 } })]); await p.reload(); await p.waitForSelector("body.ready"); await w(400);
    const menu = async (id, t) => { await card(id).click({ button: "right", position: { x: 5, y: 30 } }); await p.locator(".menu button", { hasText: t }).click(); await w(300); return (await sel())[0]; };
    const l = await menu("conv", "Convertir en liste de tâches"); let v = await items(film); const t = Object.values(v).filter((x) => x.in === l).sort((x, y) => x.o - y.o);
    eq([v[l].title, v[l].color, v.lien.a.id === l, typeof v.conv.del], ["Courses", "jaune", true, "number"]); eq(t.map((x) => [x.text.d.map((r) => r[0]).join(""), !!x.done]), [["Pain complet\n", false], ["Lait\n", true]]); eq(t[0].text.d[0], ["Pain", { b: true }]);
    await p.locator(".tool.opt", { hasText: "Plus" }).click(); await p.locator(".menu button", { hasText: "Convertir en note" }).click(); await w(300); const n = (await sel())[0]; v = await items(film); eq(v[n].text.d.map((r) => r[0]).join(""), "Courses\nPain complet\nLait\n"); eq(v.lien.a.id, n);
  });
  await check("palette d'une image, dans l'ordre et groupée", async () => {
    const png = await p.evaluate(() => { const c = document.createElement("canvas"); c.width = 600; c.height = 400; const x = c.getContext("2d"); x.fillStyle = "#14285a"; x.fillRect(0, 0, 600, 400); x.fillStyle = "#e6aa3c"; x.fillRect(400, 0, 200, 400); x.fillStyle = "#c8553d"; x.fillRect(0, 300, 200, 100); return c.toDataURL().split(",")[1]; });
    const [f] = await Promise.all([p.waitForEvent("filechooser"), (async () => { await pick(); await w(); await p.locator(".tool", { hasText: "Fichier" }).click(); })()]); await f.setFiles({ name: "plan.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }); await w(700);
    const id = (await sel())[0]; await p.locator(".tool.opt", { hasText: "Palette" }).click(); await w(500); const v = await items(film), l = (await sel()).map((i) => v[i]).sort((a, b) => a.y - b.y || a.x - b.x); eq(l.map((x) => x.hex), ["#14285a", "#e6aa3c", "#c8553d"]); eq(new Set(l.map((x) => x.grp)).size, 1); if (!(l[0].y > v[id].y)) throw new Error("place"); await p.evaluate(() => crea.C.fit(undefined, false)); await w(300); await shot("palette");
  });
  await check("palette dans une colonne", async () => {
    const v = await items(film), [id] = Object.entries(v).find(([, x]) => x.type === "image"); await apply(film, [mk("col", { type: "column", x: 1200, y: 40, w: 280, title: "Teintes" }), { o: "set", id, k: "in", v: "col" }, { o: "set", id, k: "o", v: 1 }, mk("apres", { type: "note", in: "col", o: 2, text: text("Après") })]); await p.reload(); await p.waitForSelector("body.ready"); await w(300);
    await pick(id); await p.locator(".tool.opt", { hasText: "Palette" }).click(); await w(400); eq((await p.evaluate(() => [...crea.S.board.items].filter(([, x]) => x.in === "col").sort((a, b) => a[1].o - b[1].o).map(([, x]) => x.type))), ["image", "swatch", "swatch", "swatch", "note"]);
  });
  await check("mini-carte : cachée si tout se voit, cliquable sinon, désactivable", async () => {
    const mini = p.locator(".minimap"); await pick(); await p.evaluate(() => crea.C.fit(undefined, false)); await w(300); eq(await mini.isVisible(), false);
    await p.evaluate(() => crea.C.zoomAt(2)); await w(300); eq(await mini.isVisible(), true); await shot("mini-carte"); const a = await p.evaluate(() => crea.S.view.x), b = await mini.boundingBox(); await p.mouse.click(b.x + b.width - 25, b.y + 40); await w(400); if ((await p.evaluate(() => crea.S.view.x)) === a) throw new Error("vue immobile"); eq(await sel(), []);
    await palette("mini-carte"); await k.press("Enter"); await w(300); eq(await mini.isVisible(), false); await palette("mini-carte"); await k.press("Enter"); await w(300); eq(await mini.isVisible(), true);
  });
  await check("versions : garder, tout effacer du tableau, ouvrir la copie", async () => {
    await palette("versions"); await k.press("Enter"); await p.locator(".versions-all input").fill("Avant montage"); await p.locator(".versions-all .primary").click(); await p.locator(".versions b", { hasText: "Avant montage" }).waitFor(); await shot("versions"); await k.press("Escape");
    const n = await p.locator(".world .card").count(); await p.evaluate(() => crea.C.stage.focus()); await k.press("Control+a"); await k.press("Delete"); await w(300); eq(await p.locator(".world .card").count(), 0);
    await palette("versions"); await k.press("Enter"); await p.locator(".versions .row", { hasText: "Avant montage" }).getByText("Ouvrir une copie").click(); await until("copie", async () => (await here()) === "Film (Avant montage)"); await p.evaluate(() => crea.C.fit(undefined, false)); await w(300); if ((await p.locator(".world .card").count()) < Math.min(n, 8)) throw new Error("copie incomplète");
    await k.press("Control+u"); await w(400); eq(await p.locator(".world > .card").count(), 3); await card("cfilm").locator(".tile").dblclick(); await w(300); eq(await p.locator(".world .card").count(), 0); await k.press("Control+z"); await w(300); eq(Object.values(await items(home)).length, 2); await k.press("Control+z"); await w(300); if (!(await p.locator(".world .card").count())) throw new Error("annulation");
  });
  await check("archive : enregistrée ici, ouverte sur un autre Mac", async () => {
    await palette("archiver"); await k.press("Enter"); const dir = A.dir + "/Telechargements"; await until("fichier", () => readdirSync(dir).includes("Film.creanote")); await p.locator(".toast", { hasText: "Film.creanote" }).waitFor();
    const q = await open(B); await q.keyboard.press("Control+k"); await q.keyboard.type("ouvrir une archive"); await q.waitForTimeout(400); if (shots) await q.screenshot({ path: shots + "/archive.png" }); const [f] = await Promise.all([q.waitForEvent("filechooser"), q.keyboard.press("Enter")]); await f.setFiles({ name: "Film.creanote", mimeType: "", buffer: readFileSync(dir + "/Film.creanote") });
    await until("tableau", async () => (await q.locator(".crumb.now").innerText()) === "Film"); await q.waitForTimeout(500); if ((await q.locator(".world .card").count()) < 5) throw new Error("cartes"); eq(await q.evaluate(() => { const i = document.querySelector(".picture img"); return !!i && i.naturalWidth > 0; }), true);
    const [g] = await Promise.all([q.waitForEvent("filechooser"), q.locator(".tool", { hasText: "Fichier" }).click()]); await g.setFiles({ name: "faux.creanote", mimeType: "", buffer: Buffer.from("rien") }); await q.locator(".toast", { hasText: "pas une archive" }).waitFor(); await q.close();
  });
  await check("réglages et fenêtre étroite", async () => { await palette("reglages"); await k.press("Enter"); await p.getByText("Tout sauvegarder").waitFor(); await shot("reglages"); await k.press("Escape"); await p.setViewportSize({ width: 800, height: 560 }); await w(300); await shot("etroit"); eq(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); });
  await check("aucune erreur JavaScript", () => { if (errors.length) throw new Error(errors[0]); });
  await browser.close();
} catch (e) { failed++; console.log("ARRÊT " + e.stack); }
cleanup(); console.log(`${passed} réussis, ${failed} en échec`); process.exit(failed ? 1 : 0);
