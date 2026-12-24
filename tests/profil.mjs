// Nom et couleur de chacun : un changement doit se voir tout de suite, chez soi et chez les autres.
import { chromium } from "playwright-core";
import { relay, instance, cleanup, until } from "./lib.mjs";
let failed = 0, passed = 0;
const check = async (name, f) => {
  try { await f(); passed++; console.log("  ok  " + name); } catch (e) { failed++; console.log("  KO  " + name + " : " + e.message.split("\n")[0]); }
};
const shots = process.argv[2], rgb = (h) => `rgb(${[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(", ")})`;
const violet = "#8154C7", ocre = "#B7791F", rose = "#B83280";
try {
  const hub = await relay(8796), A = await instance(4621), B = await instance(4622), L = await instance(4623);
  await A.rpc("relay", { url: hub, key: "cle-test" });
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const errors = [], person = async (x, name) => {
    await x.rpc("me", { name, color: "#0F6B5C" });
    const p = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: shots ? 2 : 1 }); p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(5000); await p.goto(x.url); await p.waitForSelector("body.ready"); return p;
  };
  const a = await person(A, "Nora"), b = await person(B, "Sam"), l = await person(L, "Lou");
  const settings = async (p) => { await p.locator("[aria-label=Réglages]").first().click(); await p.locator(".menu, .pop").getByText("Réglages", { exact: true }).click(); return p.locator(".modal.settings"); };
  const pick = async (p, color, name) => { const m = await settings(p); await m.locator(`[aria-label="${color}"]`).click(); if (name) { await m.locator("input.field").first().fill(name); await m.locator("input.field").first().press("Tab"); } return m; };
  const shows = (what, p, sel, color, prop = "backgroundColor") => until(what, () => p.locator(sel).first().evaluate((e, [c, k]) => getComputedStyle(e)[k] === c, [rgb(color), prop]), 3000);
  const open = async (p, id) => { await p.evaluate((i) => localStorage.setItem("last", i), id); await p.reload(); await p.waitForSelector("body.ready"); };
  // Une tâche assignée à Nora et un commentaire de sa main.
  const nora = (await A.rpc("init")).me.id, text = (t) => ({ r: 0, d: [[t + "\n", {}]] });
  const fill = (b) => [{ o: "new", id: "todo" + b.slice(0, 8), v: { type: "todo", x: 60, y: 60, w: 280 } }, { o: "new", id: "task" + b.slice(0, 8), v: { type: "task", in: "todo" + b.slice(0, 8), o: 1, text: text("Relire"), who: nora } },
    { o: "new", id: "comm" + b.slice(0, 8), v: { type: "comment", x: 420, y: 60, w: 280 } }, { o: "new", id: "mess" + b.slice(0, 8), v: { type: "msg", in: "comm" + b.slice(0, 8), o: 1, by: nora, at: Date.now(), text: text("Bonjour") } }];
  const TASK = "[data-type=task] .avatar", MSG = "[data-type=msg] .avatar";

  const root = "projetprofil", sub = "sousprofil00", home = (await A.rpc("init")).home;
  await A.rpc("apply", { groups: [{ b: home, ops: [{ o: "new", id: "carteprofil0", v: { type: "board", ref: root, x: 0, y: 0 } }] }] });
  await A.rpc("apply", { groups: [{ b: root, ops: [{ o: "meta", k: "title", v: "Atlas" }, { o: "new", id: "cartesous000", v: { type: "board", ref: sub, x: 60, y: 400 } }, ...fill(root)] }] });
  await A.rpc("apply", { groups: [{ b: sub, ops: [{ o: "meta", k: "title", v: "Repérages" }, ...fill(sub)] }] });
  await open(a, root); await a.locator(TASK).waitFor(); await a.locator(MSG).waitFor();

  await check("seul : la couleur change sur ma tâche et mon commentaire, sans rouvrir le tableau", async () => {
    await pick(a, violet); await shows("tâche", a, TASK, violet); await shows("commentaire", a, MSG, violet);
    if (shots) await a.screenshot({ path: shots + "/seul.png" });
  });
  await a.keyboard.press("Escape");

  await A.rpc("share", { b: root }); const i = await A.rpc("share_info", { b: root });
  await B.rpc("join", { link: i.editor }); await L.rpc("join", { link: i.reader });
  await open(a, root); for (const [x, p] of [[B, b], [L, l]]) { await until("projet reçu", async () => Object.keys((await x.rpc("open", { id: root })).items).length >= 5); await open(p, root); }
  await b.locator(TASK).waitFor(); await b.mouse.move(700, 600); await a.mouse.move(600, 500); await a.mouse.move(610, 510);
  await until("présence", async () => (await b.locator(".cursor").count()) >= 1 && (await a.locator(".faces .avatar").count()) === 2, 25000);
  const cursorOf = (p, name) => p.locator(".cursor", { hasText: name });
  const cursor = (p, name, color) => until("curseur", async () => (await cursorOf(p, name).evaluate((e) => e.style.getPropertyValue("--c"))) === color, 3000);

  await check("chez moi, projet partagé", async () => { await pick(a, ocre, "Nora B"); await shows("tâche", a, TASK, ocre); await a.keyboard.press("Escape"); });
  await check("chez l'autre : tâche et commentaire", async () => { await shows("tâche", b, TASK, ocre); await shows("commentaire", b, MSG, ocre); });
  await check("chez l'autre : pastille en haut", () => shows("pastille", b, ".faces [title='Nora B']", ocre));
  await check("chez l'autre : curseur et son nom, sans que je bouge la souris", () => cursor(b, "Nora B", ocre));
  await check("chez l'autre : liste de partage", async () => { await b.locator(".txt", { hasText: "Partager" }).click(); await shows("liste", b, ".people .row:has-text('Nora B') .avatar", ocre); await b.keyboard.press("Escape"); });

  await until("sous-tableau reçu", async () => Object.keys((await B.rpc("open", { id: sub })).items).length >= 4);
  await open(a, sub); await open(b, sub); await b.mouse.move(700, 600); await b.mouse.move(690, 600); await a.mouse.move(600, 500); await a.mouse.move(610, 510); await b.locator(".cursor", { hasText: "Nora" }).waitFor({ timeout: 25000 }); await b.locator(TASK).waitFor();
  if (shots) await b.screenshot({ path: shots + "/autre.png" });
  await check("dans un sous-tableau : chez moi puis chez l'autre", async () => {
    await pick(a, rose, "Nora"); await shows("chez moi", a, TASK, rose); await a.keyboard.press("Escape");
    await shows("tâche", b, TASK, rose); await shows("commentaire", b, MSG, rose); await shows("pastille", b, ".faces [title=Nora]", rose); await cursor(b, "Nora", rose);
  });
  await open(l, sub); await l.mouse.move(500, 500); await l.mouse.move(510, 510);
  await check("une personne en lecture seule a aussi son nom et sa couleur", async () => { await pick(l, violet); await shows("pastille", a, ".faces [title=Lou]", violet); });
  await check("réglages : aperçu, clics rapprochés et nom gardé en fermant avec Échap", async () => {
    const m = await settings(a); for (const c of ["#0F6B5C", "#C8553D", "#3B5B92", violet]) await m.locator(`[aria-label="${c}"]`).click();
    await m.locator("input.field").first().fill("Nora C"); await shows("aperçu", a, ".melook .avatar", violet); if (shots) await a.screenshot({ path: shots + "/reglages.png" });
    await a.keyboard.press("Escape"); await until("enregistré", async () => { const { me } = await A.rpc("init"); return me.name === "Nora C" && me.color === violet; }, 3000);
    await until("nom et couleur chez l'autre", () => b.locator(".faces [title='Nora C']").evaluate((e, c) => getComputedStyle(e).backgroundColor === c, rgb(violet)), 3000);
  });
  await check("ma couleur devient celle de l'application, lisible en clair et en sombre", async () => {
    await open(a, root);
    for (const theme of ["Clair", "Sombre"]) for (const c of ["#0F6B5C", "#C8553D", "#3B5B92", "#8154C7", "#B7791F", "#B83280", "#2B7A3D", "#4A5568"]) {
      const m = await settings(a); await m.getByText(theme, { exact: true }).click(); await m.locator(`[aria-label="${c}"]`).click();
      const r = await a.evaluate(() => {
        const cs = getComputedStyle(document.documentElement), d = document.createElement("i"); document.body.append(d);
        const v = (n) => { d.style.color = cs.getPropertyValue(n); return getComputedStyle(d).color.match(/[\d.]+/g).slice(0, 3).map(Number); };
        const lum = (x) => { const [r, g, b] = x.map((y) => (y /= 255) <= 0.04045 ? y / 12.92 : ((y + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const k = (x, y) => { const [p, q] = [lum(v(x)), lum(v(y))].sort((i, j) => j - i); return (p + 0.05) / (q + 0.05); };
        const out = { accent: v("--accent").join(), carte: k("--accent", "--card"), barre: k("--accent", "--chrome"), bouton: k("--on-accent", "--accent"), actif: k("--ink", "--accent-soft") }; d.remove(); return out;
      });
      const [x, y, z] = r.accent.split(",").map(Number), hue = (p) => { const [r, g, b] = p, mx = Math.max(...p), d = mx - Math.min(...p); return 60 * (mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4); };
      const gap = Math.abs(hue([x, y, z]) - hue([1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)))); if (Math.min(gap, 360 - gap) > 8) throw new Error(`${theme} ${c} : teinte ${r.accent}`);
      for (const n of ["carte", "barre", "bouton", "actif"]) if (r[n] < 4.5) throw new Error(`${theme} ${c} : ${n} ${r[n].toFixed(2)}`);
      await a.waitForTimeout(150); if (shots) await a.screenshot({ path: `${shots}/${theme}-${c.slice(1)}.png` }); await a.keyboard.press("Escape");
    }
    const autre = await b.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()); if (autre !== "#0f6b5c") throw new Error("chez l'autre : " + autre);
  });
  await check("aucune erreur JavaScript", () => { if (errors.length) throw new Error(errors[0]); });
  await browser.close();
} catch (e) { failed++; console.log("ARRÊT " + e.stack); }
cleanup(); console.log(`${passed} réussis, ${failed} en échec`); process.exit(failed ? 1 : 0);
