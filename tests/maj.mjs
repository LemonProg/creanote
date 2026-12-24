// Fenêtre de mise à jour, avec un faux système à la place de Tauri. Usage : node maj.mjs [dossier des captures]
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { instance, cleanup } from "./lib.mjs";
const shots = process.argv[2];
const step = (t) => console.log("  ok  " + t);
let browser;
try {
  const a = await instance(7741);
  browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const lance = async (maj, avant) => {
    const p = await (await browser.newContext({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 2 })).newPage();
    await p.addInitScript(({ maj }) => {
      const vu = (window.vu = { check: 0, install: 0, liens: [] }); let ecoute;
      window.__TAURI__ = { event: { listen: (_, f) => (ecoute = f) }, core: { invoke: async (c, x) => {
        if (c === "rpc") { const r = await (await fetch("/rpc/" + x.cmd, { method: "POST", body: JSON.stringify(x.args) })).json(); if ("err" in r) throw r.err; return r.ok; }
        if (c === "version") return "0.1.3";
        if (c === "pending") return maj?.lien ?? null;
        if (c === "open_external") return vu.liens.push(x.target);
        if (c === "update_check") { vu.check++; if (maj === "coupé") throw "Pas de réseau."; return maj; }
        if (c === "update_install") { vu.install++; ecoute({ payload: { t: "update", pct: 40 } }); await new Promise((r) => setTimeout(r, 400)); if (vu.install === 1) throw "Mise à jour refusée."; return new Promise(() => {}); }
      } } };
    }, { maj });
    await avant?.(p);
    await p.goto(a.url); await p.waitForSelector("body.ready"); p.setDefaultTimeout(4000);
    return p;
  };
  const neuve = { version: "0.1.4", notes: "Les grosses images arrivent plus vite.", misplaced: false }, vu = (p) => p.evaluate(() => window.vu);

  let p = await lance(neuve); const m = p.locator(".modal.update");
  await m.waitFor(); assert.match(await m.innerText(), /CreaNote 0\.1\.4 est disponible[\s\S]*grosses images/);
  if (shots) await p.screenshot({ path: `${shots}/maj.png` });
  await m.getByText("Installer et relancer").click();
  assert.equal(await m.locator("progress").evaluate((x) => x.value), 40);
  assert.equal(await m.getByText("Plus tard").getAttribute("disabled"), "");
  await m.getByText("Mise à jour refusée.").waitFor(); await m.getByText("Réessayer").click(); await m.locator("progress").waitFor();
  assert.equal((await vu(p)).install, 2); step("proposée au lancement, progression, échec puis nouvel essai");

  p = await lance(neuve); await p.locator(".modal.update").getByText("Plus tard").click();
  assert.equal(await p.locator(".modal").count(), 0); assert.equal((await vu(p)).install, 0); step("« Plus tard » n'installe rien");

  p = await lance({ ...neuve, lien: "creanote://rejoindre/abc" }); await p.locator(".modal.share").waitFor(); await p.waitForTimeout(1300);
  assert.equal(await p.locator(".modal.update").count(), 0); await p.keyboard.press("Escape"); await p.locator(".modal.update").waitFor(); step("attend qu'une invitation ouverte soit traitée");

  p = await lance({ ...neuve, misplaced: true }); await p.locator(".modal.update").getByText("Télécharger", { exact: true }).click();
  assert.deepEqual((await vu(p)).liens, ["https://creanote-relais.lemonprog.workers.dev"]); step("hors du dossier Applications : renvoie vers le site");

  for (const x of [null, "coupé"]) { p = await lance(x); await p.waitForTimeout(500); assert.equal((await vu(p)).check, 1); assert.equal(await p.locator(".modal,.toast").count(), 0); }
  step("à jour ou sans réseau : silence au lancement");

  const reglages = async () => { await p.locator("[title^=Réglages], [aria-label^=Réglages]").first().click(); await p.locator(".menu, .pop").getByText("Réglages", { exact: true }).click(); return p.locator(".modal.settings"); };
  let s = await reglages(); await s.getByText("CreaNote 0.1.3").waitFor();
  if (shots) await p.screenshot({ path: `${shots}/reglages.png` });
  await s.getByText("Chercher une mise à jour").click(); await p.locator(".toast", { hasText: "Pas de réseau." }).waitFor(); step("recherche à la demande dans les réglages");
  await s.locator(".check", { hasText: "Chercher les mises à jour au lancement" }).locator("input").uncheck(); await p.waitForTimeout(300);
  p = await lance(neuve); await p.waitForTimeout(500); assert.equal((await vu(p)).check, 0); step("désactivable : plus aucune demande au lancement");
  console.log("mises à jour : tout est bon");
} catch (e) { console.error(e); process.exitCode = 1; } finally { await browser?.close(); cleanup(); }
