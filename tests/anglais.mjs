// L'application en anglais : chaque écran est ouvert, et aucun mot français ne doit y rester.
// CAPTURES=<dossier> garde une image de chaque écran.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { relay, instance, cleanup, until } from "./lib.mjs";
const shots = process.env.CAPTURES; if (shots) mkdirSync(shots, { recursive: true });
const francais = /[éèêëàâçùûîïôœ«»]|\b(le|la|les|des|une|un|du|pour|avec|dans|ton|tes|sur|et|ou|pas|est|carte|cartes|tableau|tableaux|aucun|aucune|accueil)\b/i;
let browser, n = 0, ko = 0;
try {
  const [hub, A] = await Promise.all([relay(8821), instance(7821)]);
  await A.rpc("relay", { url: hub, key: "cle-test" });
  browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, locale: "en-US", deviceScaleFactor: shots ? 2 : 1 }), p = await ctx.newPage(), errors = [];
  p.setDefaultTimeout(6000); p.on("pageerror", (e) => errors.push(e.stack)); await p.goto(A.url); await p.waitForSelector("body.ready"); await p.waitForTimeout(300);
  const lire = () => p.evaluate(() => { const l = [document.body.innerText]; for (const e of document.querySelectorAll("[title],[aria-label],[placeholder],[data-ph]")) l.push(...["title", "aria-label", "placeholder", "data-ph"].map((a) => e.getAttribute(a)).filter(Boolean)); return l.join("\n"); });
  const voir = async (nom, permis = /$^/) => {
    await p.waitForTimeout(250); if (shots) await p.screenshot({ path: `${shots}/${String(++n).padStart(2, "0")}-${nom}.png` });
    const reste = [...new Set((await lire()).split("\n").filter((l) => francais.test(l) && !permis.test(l)))];
    if (reste.length) { ko++; console.log(`  KO  ${nom} :\n      ${reste.join("\n      ")}`); } else console.log("  ok  " + nom);
  };
  const ferme = async () => { for (let i = 0; i < 3; i++) await p.keyboard.press("Escape"); await p.locator(".veil").first().click({ position: { x: 4, y: 4 }, timeout: 500 }).catch(() => {}); await p.waitForTimeout(120); };
  const action = async (q) => { await p.keyboard.press("Control+k"); await p.waitForTimeout(150); await p.keyboard.type(q); await p.waitForTimeout(350); await p.keyboard.press("Enter"); await p.waitForTimeout(350); };
  
  await voir("accueil-vide");
  await A.rpc("me", { name: "Ana", color: "#0F6B5C" });
  const home = (await A.rpc("init")).home, T = await A.rpc("new_board", { title: "Film" });
  await A.rpc("apply", { groups: [{ b: home, ops: [{ o: "new", id: "t", v: { type: "board", ref: T, x: 40, y: 40 } }] }] });
  const day = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
  const v = { a: { type: "note", text: "Brief" }, b: { type: "todo", title: "Shopping" }, c: { type: "task", in: "b", o: 1, text: "Rent the camera", due: day(-2) }, c2: { type: "task", in: "b", o: 2, text: "Call Sam", due: day(3), done: true }, d: { type: "column", title: "" }, e: { type: "link" }, f: { type: "swatch", hex: "#C8553D" }, g: { type: "comment", text: "Nice", who: "x" }, h: { type: "sketch" }, i: { type: "table", "r:a": { o: 0 }, "r:b": { o: 1 }, "k:x": { o: 0, w: 120 }, "k:y": { o: 1, w: 120 }, "c:a:x": { v: "1.5" }, "c:a:y": { v: "=ROUND(A1*2, 1)" }, "c:b:x": { v: "=IF(A1>1,\"yes\",\"no\")" } }, j: { type: "doc" }, k: { type: "map" } };
  await A.rpc("apply", { groups: [{ b: T, ops: Object.entries(v).map(([id, x], i) => ({ o: "new", id, v: { x: (i % 4) * 310, y: Math.floor(i / 4) * 260, z: i, ...x } })) }] });
  await p.reload(); await p.waitForSelector("body.ready"); await voir("accueil");
  await p.locator(".world .tile").first().dblclick(); await p.waitForTimeout(500); await voir("tableau");
  for (const [t, sel] of [["note", "a"], ["liste", "b"], ["tache", "c"], ["couleur", "f"], ["tableur", "i"], ["document", "j"], ["croquis", "h"]]) { await p.evaluate((id) => { const S = crea.S ?? crea.C.S; S.sel?.clear?.(); }, sel).catch(() => {}); await p.locator(`.world [data-id="${sel}"]`).first().click({ position: { x: 8, y: 8 } }).catch(() => {}); await voir("choisi-" + t); await ferme(); }
  await p.locator('.world [data-id="a"]').first().click({ button: "right" }); await voir("menu-carte"); await ferme();
  await p.mouse.click(1250, 780, { button: "right" }); await voir("menu-fond"); await ferme();
  await p.keyboard.press("Control+k"); await voir("recherche"); await ferme();
  for (const [nom, q] of [["reglages", "settings"], ["taches", "my tasks"], ["claude", "claude"], ["appareils", "my devices"], ["raccourcis", "keyboard shortcuts"], ["versions", "versions of this"], ["notifications", "notifications"], ["corbeille", "trash"], ["a-trier", "unsorted"], ["navigateur", "capture from"], ["nouveautes", "what's new"], ["rejoindre", "join a project"], ["export", "export this"]]) {
    await action(q); await voir(nom, nom === "reglages" ? /^Français$/ : undefined); await ferme();
  }
  await action("share this"); await voir("partager"); await p.getByText("Turn on sharing").click(); await p.getByText("Can edit").waitFor(); await voir("partage"); await p.getByText("Stop sharing").click(); await voir("arreter"); await ferme(); await ferme();
  // Une erreur du moteur arrive traduite.
  await assert.rejects(A.rpc("revoke", { project: "x", out: [], keep: [] })); await assert.rejects(A.rpc("share", { b: home }), /Home is private/);
  await until("calcul", async () => /3[\s\S]*yes/.test(await p.locator('.world [data-id="i"]').innerText())); console.log("  ok  formule à l'anglaise");
  // On repasse en français depuis les réglages.
  await action("settings"); await p.getByText("Français", { exact: true }).click(); await p.waitForTimeout(900); await p.waitForSelector("body.ready"); assert.match(await lire(), /Partager/); assert.equal(await p.evaluate(() => document.documentElement.lang), "fr");
  await assert.rejects(A.rpc("share", { b: home }), /L'accueil est privé/); console.log("  ok  retour au français dans les réglages");
  assert.deepEqual(errors, []);
  if (ko) throw new Error(`${ko} écrans gardent du français`);
  console.log("anglais : tout est bon");
} catch (e) { console.error(e); process.exitCode = 1; } finally { await browser?.close(); cleanup(); }
