// Sauvegarde automatique, dans un vrai navigateur. Usage : node sauvegarde.mjs [dossier des captures]
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { instance, cleanup, tmp, until } from "./lib.mjs";
const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
let failed = 0, passed = 0; const errors = [];
const check = async (name, f) => { try { await f(); passed++; console.log("  ok  " + name); } catch (e) { failed++; console.log("  KO  " + name + " : " + e.message.split("\n").slice(0, 3).join(" | ")); } };
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} au lieu de ${JSON.stringify(b)}`); };
try {
  const parent = tmp(), disk = join(parent, "disque"), neuf = tmp(); mkdirSync(disk);
  const A = await instance(4681); let B = await instance(4682, neuf); const { home } = await A.rpc("init");
  const mk = (id, v) => ({ o: "new", id, v }), text = (t) => ({ r: 0, d: [[t + "\n", {}]] }), film = await A.rpc("new_board", { title: "Film" });
  const img = (await (await fetch(A.url + "/bytes/add_file?name=a.png", { method: "POST", body: readFileSync(new URL("../relay/public/tableau.webp", import.meta.url)) })).json()).ok;
  await A.rpc("apply", { groups: [{ b: home, ops: [mk("cfilm", { type: "board", ref: film, x: 0, y: 0 })] }, { b: film, ops: [mk("n", { type: "note", x: 40, y: 40, w: 260, text: text("Repérages") }), mk("i", { type: "image", x: 340, y: 40, w: 300, ...img })] }] });
  await A.rpc("settings", { news: "0.2.0" });
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const ask = { dir: disk };
  const open = async (inst) => { const p = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: shots ? 2 : 1 }); p.on("pageerror", (e) => errors.push(e.stack)); p.on("dialog", (d) => (ask.dir ? d.accept(ask.dir) : d.dismiss())); p.setDefaultTimeout(5000); await p.goto(inst.url); await p.waitForSelector("body.ready"); return p; };
  let p = await open(A); const shot = (n) => shots && p.screenshot({ path: `${shots}/${n}.png` });
  const settings = async () => { await p.keyboard.press("Control+k"); await p.keyboard.type("reglages"); await p.waitForTimeout(350); await p.keyboard.press("Enter"); await p.locator(".autobackup .row").waitFor(); await p.locator(".autobackup").scrollIntoViewIfNeeded(); };
  const auto = () => p.locator(".autobackup"), root = join(disk, "Sauvegarde CreaNote"); let code = "";

  await check("renoncer au choix du dossier ne change rien", async () => { ask.dir = ""; await settings(); await shot("avant"); await auto().getByText("Choisir un dossier").click(); await p.waitForTimeout(300); eq((await A.rpc("backup")).dir, null); ask.dir = disk; });
  await check("activer : code montré une fois, première copie faite", async () => {
    await auto().getByText("Choisir un dossier").click(); await p.locator(".code").waitFor(); code = await p.locator(".code").innerText(); if (!/^([0-9A-Z]{5}-){4}[0-9A-Z]{5}$/.test(code)) throw new Error(code); await shot("code");
    await p.getByText("Je l'ai rangé").click(); await auto().getByText(/Dernière sauvegarde : aujourd'hui/i).waitFor(); await auto().scrollIntoViewIfNeeded(); await shot("active"); eq(readdirSync(join(root, "tableaux")).length, 2); eq((await A.rpc("backup")).missing, 0);
  });
  await check("sauvegarder maintenant, puis disque débranché et rebranché", async () => {
    await A.rpc("apply", { groups: [{ b: film, ops: [mk("n2", { type: "note", x: 40, y: 300, w: 260, text: text("Ajout") })] }] });
    await auto().getByText("Sauvegarder maintenant").click(); await until("deuxième copie", () => readdirSync(join(root, "tableaux")).length === 4);
    renameSync(disk, disk + "2"); await auto().getByText("Sauvegarder maintenant").click(); await auto().getByText(/introuvable/).waitFor(); await shot("debranche"); renameSync(disk + "2", disk);
    await auto().getByText("Sauvegarder maintenant").click(); await until("reprise", async () => (await A.rpc("backup")).error === null); await p.waitForTimeout(200); eq(await auto().getByText(/introuvable/).count(), 0);
  });
  await check("restaurer en copie : l'original ne change pas", async () => {
    await A.rpc("apply", { groups: [{ b: film, ops: [{ o: "del", id: "n" }] }] });
    await auto().getByText("Restaurer").click(); await p.getByText("Continuer").click(); await p.locator(".modal.restore select").waitFor(); await shot("restaurer");
    eq(await p.locator(".modal.restore option").count(), 2); await p.locator(".modal.restore .primary").click(); await p.getByText("Une copie de tes tableaux est sur ton accueil").waitFor(); await p.waitForTimeout(300); await shot("copie");
    eq(await p.locator(".crumb.now").innerText().then((t) => t.startsWith("Sauvegarde du")), true); eq(Object.keys((await A.rpc("open", { id: film })).items).sort(), ["i", "n2"]);
  });
  await check("arrêter garde la copie", async () => { await settings(); await auto().getByText("Arrêter").click(); await p.locator(".modal.confirm .primary").click(); await auto().getByText("Choisir un dossier").waitFor(); eq((await A.rpc("backup")).dir, null); eq(readdirSync(join(root, "tableaux")).length, 4); await p.close(); });
  await check("Mac neuf : mauvais code refusé, puis tout revient", async () => {
    p = await open(B); await settings(); await auto().getByText("Restaurer").click(); await p.getByText("Choisir", { exact: true }).click(); const f = p.locator(".modal.restore input");
    await f.fill("ABC"); await p.getByText("Continuer").click(); await p.getByText("25 lettres et chiffres").waitFor(); await f.fill("2".repeat(25)); await p.getByText("Continuer").click(); await p.getByText("Aucune sauvegarde ne s'ouvre").waitFor();
    await f.fill(code.toLowerCase().replaceAll("-", " ")); await p.getByText("Continuer").click(); await p.getByText("Ce Mac est encore vide").waitFor(); await shot("neuf"); await p.locator(".modal.restore .primary").click(); await p.getByText("Relancer CreaNote", { exact: true }).waitFor(); await p.close();
    B.stop(); await until("arrêt", async () => !(await fetch(B.url).catch(() => null))); B = await instance(4682, neuf); eq((await B.rpc("init")).home, home); p = await open(B); await p.locator('.card[data-id="cfilm"]').dblclick(); await p.waitForFunction(() => [...document.querySelectorAll(".world img")].some((i) => i.naturalWidth > 0)); await shot("revenu"); eq((await B.rpc("backup")).dir, root);
  });
  await check("rappel au lancement si le disque manque depuis longtemps", async () => {
    await B.rpc("backup_now"); const f = join(neuf, "sauvegarde.json"), v = JSON.parse(readFileSync(f)); writeFileSync(f, JSON.stringify({ ...v, at: v.at - 9 * 864e5 })); renameSync(disk, disk + "3");
    await p.reload(); await p.getByText("Branche ton disque de sauvegarde").waitFor(); await shot("rappel");
  });
  await browser.close();
} catch (e) { failed++; console.log(e); } finally { cleanup(); }
if (errors.length) { failed++; console.log(errors.join("\n")); }
console.log(`${passed} réussis, ${failed} échoués`); process.exit(failed ? 1 : 0);
