// Claude dans CreaNote : ses outils passent par le vrai relais MCP, comme depuis l'application Claude.
// Usage : node claude.mjs [dossier des captures]
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { chromium } from "playwright-core";
import { instance, until, cleanup, sleep, tmp } from "./lib.mjs";
import { claude, svg, PLANS } from "./claude-outils.mjs";
const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
const step = (t) => console.log("  ok  " + t);

let browser;
try {
  const dir = tmp(); let app = await instance(4621, dir); const { home } = await app.rpc("init");
  const board = async (title, on = home, y = 0) => { const b = await app.rpc("new_board", { title }), id = "v" + Math.random().toString(36).slice(2, 9); await app.rpc("apply", { groups: [{ b: on, ops: [{ o: "new", id, v: { type: "board", ref: b, x: 0, y } }] }] }); return b; };
  const put = (b, id, v) => app.rpc("apply", { groups: [{ b, ops: [{ o: "new", id, v }] }] });
  const items = async (b) => (await app.rpc("open", { id: b })).items, alive = async (b) => Object.values(await items(b)).filter((v) => !v.del);
  const secret = await board("Client confidentiel"), film = await board("Film", home, 200), sub = await board("Repérages", film), c = claude(dir);
  await put(secret, "s1", { type: "note", x: 0, y: 0, text: "budget 90 000" });
  await put(film, "n1", { type: "note", x: 0, y: 200, text: "Idée de départ" });
  await put(film, "sc", { type: "board", ref: secret, sc: true, x: 300, y: 0 });

  assert.equal(statSync(dir + "/claude.sock").mode & 0o777, 0o600);
  const init = await c.ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "essai", version: "1" } });
  assert.equal(init.result.serverInfo.name, "creanote"); assert.equal((await c.ask("tools/list")).result.tools.length, 21);
  await until("Claude vu", async () => (await app.rpc("claude")).seen);
  for (const t of ["lister_tableaux", "storyboard", "creer_tableau", "annuler"]) await assert.rejects(c.use(t, { titre: "x", plans: PLANS }), /n'a pas activé Claude/);
  step("rien sans l'accord de la personne");

  await app.rpc("claude_set", { on: true });
  assert.match(await c.use("lister_tableaux"), /Aucun tableau autorisé/);
  for (const b of [film, sub, home, secret, "zz"]) await assert.rejects(c.use("lire_tableau", { tableau: b }), /non autorisé/);
  await app.rpc("claude_set", { b: film, level: 1 });
  const l = (await c.use("lister_tableaux")).tableaux; assert.deepEqual(l.map((x) => x.titre).sort(), ["Film", "Repérages"]); assert.equal(l.find((x) => x.titre === "Film").dans, null);
  const lu = await c.use("lire_tableau", { tableau: film }), txt = JSON.stringify(lu); assert.ok(txt.includes("Idée de départ") && !/confidentiel|budget/i.test(txt) && !txt.includes(secret), txt);
  await assert.rejects(c.use("ajouter_cartes", { tableau: film, cartes: [{ type: "note", texte: "x" }] }), /lecture seule/);
  await app.rpc("claude_set", { b: film, level: 2 }); await app.rpc("claude_set", { b: sub, level: 0 });
  await assert.rejects(c.use("lire_tableau", { tableau: sub }), /non autorisé/); await app.rpc("claude_set", { b: sub, level: null });
  step("un tableau à la fois, sans fuite de titres ni de raccourcis");

  const before = JSON.stringify(await items(film));
  await assert.rejects(c.use("storyboard", { titre: "x", tableau: film, plans: [{ description: "a", dessin: svg("<image href='https://a.fr/x.png'/>") }] }), /Plan 1 : Élément SVG refusé/);
  await assert.rejects(c.use("ajouter_cartes", { tableau: film, cartes: [{ type: "tableau", titre: "Orphelin" }, { type: "ligne", de: "nulle", vers: "part" }] }), /ni une carte/);
  assert.equal(JSON.stringify(await items(film)), before); assert.equal((await app.rpc("search", { q: "Orphelin" })).boards.length, 0);
  step("une demande fautive ne laisse rien derrière elle");

  const ajout = await c.use("ajouter_cartes", { tableau: film, cartes: [
    { type: "colonne", ref: "col", titre: "Lumière", couleur: "ciel", cartes: [{ type: "note", texte: "# Aube\nTon **froid**\n- brume\n- contre-jour" }, { type: "couleur", hex: "#E2A93B", titre: "Ocre" }] },
    { type: "taches", ref: "t", titre: "À faire", taches: [{ texte: "Repérage", fait: true }, { texte: "Casting" }] },
    { type: "tableur", titre: "Budget", lignes: [["Poste", "€"], ["Décor", "1200"], ["Total", "=SOMME(B2:B2)"]] },
    { type: "tableau", titre: "Références", icone: "camera", cartes: [{ type: "note", texte: "Dedans" }] }, { type: "document", titre: "Note d'intention", texte: "Un film court." },
    { type: "lien", url: "https://example.com", titre: "Exemple" }, { type: "ligne", de: "col", vers: "t", texte: "puis" }] });
  assert.equal(ajout.cartes.length, 7);
  const relu = await c.use("lire_tableau", { tableau: film }), col = relu.cartes.find((x) => x.titre === "Lumière");
  assert.equal(col.cartes[0].texte, "# Aube\nTon **froid**\n- brume\n- contre-jour"); assert.equal(relu.cartes.find((x) => x.type === "tableur").resultats[2][1], "1200"); assert.equal(relu.lignes[0].texte, "puis");
  const ref = relu.cartes.find((x) => x.titre === "Références").tableau; assert.equal((await c.use("lire_tableau", { tableau: ref })).cartes[0].texte, "Dedans");
  step("tous les types de cartes, relus à l'identique");

  const id = (t) => relu.cartes.find((x) => x.titre === t).id, note = col.cartes[0].id;
  await c.use("modifier_cartes", { tableau: film, changements: [{ id: "n1", texte: "Réécrit par Claude", couleur: "jaune", x: 40 }, { id: id("À faire"), titre: "Plus tard" }, { id: note, texte: "Remplacé" }, { id: id("Références"), titre: "Moodboard" }] });
  await app.rpc("text", { b: film, id: note, k: "text", r: (await items(film))[note].text.r, d: [["Retouché par moi\n", {}]] });
  const log = (await app.rpc("claude")).log, last = log.find((x) => x.wrote); assert.equal(last.what, "A modifié 4 cartes");
  // L'annulation survit à un redémarrage.
  app.stop(); await sleep(200); app = await instance(4621, dir);
  const un = await app.rpc("claude_undo", { id: last.id }), apres = await items(film); assert.deepEqual([un.changed, un.kept], [true, 1]);
  assert.equal(apres.n1.text.d[0][0], "Idée de départ\n"); assert.deepEqual([apres.n1.color, apres.n1.x], [undefined, 0]); assert.equal(apres[note].text.d[0][0], "Retouché par moi\n"); assert.equal((await app.rpc("info", { id: ref })).title, "Références");
  await assert.rejects(app.rpc("claude_undo", { id: last.id }), /plus rien/);
  step("modification annulée après redémarrage, ma retouche conservée");

  await c.use("supprimer_cartes", { tableau: film, cartes: [id("Lumière")] }); let v = await items(film); assert.ok(v[id("Lumière")].del && Object.values(v).find((x) => x.type === "line").del);
  assert.match(await c.use("annuler"), /corbeille/); v = await items(film); assert.ok(!v[id("Lumière")].del && !Object.values(v).find((x) => x.type === "line").del);
  await app.rpc("apply", { groups: [{ b: film, ops: [{ o: "set", id: "n1", k: "lock", v: true }] }] }); await assert.rejects(c.use("supprimer_cartes", { tableau: film, cartes: ["n1"] }), /verrouillée/);
  const n = (await alive(film)).length; await c.use("ajouter_cartes", { tableau: film, cartes: [{ type: "note", texte: "a" }, { type: "note", texte: "b" }] }); assert.equal((await alive(film)).length, n + 2);
  await app.rpc("undo"); assert.equal((await alive(film)).length, n); await app.rpc("redo"); assert.equal((await alive(film)).length, n + 2); await c.use("annuler"); assert.equal((await alive(film)).length, n);
  step("suppression, carte verrouillée, ⌘Z de l'application");

  // Lire beaucoup de tableaux ne vide pas l'historique d'annulation de la personne.
  for (let i = 0; i < 8; i++) await put(await board("B" + i, film, 900), "x", { type: "note", x: 0, y: 0, text: "t" });
  await put(film, "moi", { type: "note", x: 0, y: 2000, text: "à moi" });
  for (const t of (await c.use("lister_tableaux")).tableaux) await c.use("lire_tableau", { tableau: t.id });
  await app.rpc("undo"); assert.ok(!(await items(film)).moi);
  step("la lecture ne touche pas à l'historique de la personne");

  // --- À l'écran ---
  browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const p = await (await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2 })).newPage(), errors = [];
  p.on("pageerror", (e) => errors.push(e.stack)); p.setDefaultTimeout(6000);
  const shot = (name) => (shots ? p.screenshot({ path: `${shots}/${name}.png` }) : null);
  await p.goto(app.url); await p.waitForSelector("body.ready");
  await p.getByText("C'est parti").click(); // des tableaux existaient déjà : la fenêtre des nouveautés s'ouvre
  const sb = await c.use("storyboard", { titre: "Vers le sommet", plans: PLANS }); await p.locator(".toast", { hasText: "Claude a créé un storyboard de 4 plans" }).waitFor();
  assert.equal(await p.locator(".crumb.now").innerText(), "Accueil"); await shot("claude-1-accueil");
  await c.use("montrer_tableau", { tableau: sb.tableau }); await until("tableau ouvert", async () => (await p.locator(".crumb.now").innerText()) === "Vers le sommet");
  await until("dessins affichés", () => p.evaluate(() => { const l = [...document.querySelectorAll(".picture img")]; return l.length === 3 && l.every((i) => i.complete && i.naturalWidth >= 1200); })); await sleep(300); await shot("claude-2-storyboard");
  // Aucune carte n'en recouvre une autre, et les hauteurs estimées restent proches de la réalité.
  const gaps = async () => p.evaluate(() => { const { S, C } = crea, l = [...S.board.items].filter(([, v]) => !v.del && !v.in && v.type !== "line").map(([i]) => ({ i, t: S.board.items.get(i).type, ...C.rect(i) })), bad = []; for (const a of l) for (const b of l) if (a.i < b.i && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) bad.push([a, b]); return { bad, l }; });
  assert.deepEqual((await gaps()).bad, []);
  const suite = await c.use("storyboard", { titre: "Séquence 2", tableau: sb.tableau, premier_numero: 5, format: "9:16", plans: [{ description: "Une description volontairement longue, pour vérifier que la rangée suivante descend assez bas et que rien ne se recouvre, même quand la légende prend plusieurs lignes.\n- un\n- deux" }, { description: "b" }, { description: "c" }, { description: "d" }] });
  assert.equal(suite.plans[0].plan, 5); await p.evaluate(() => crea.C.fit(undefined, false)); await sleep(400); assert.deepEqual((await gaps()).bad, []); await shot("claude-3-suite");
  await p.locator("button[title=Exporter]").click(); await p.locator(".menu button", { hasText: "PNG" }).click(); await p.locator(".toast", { hasText: "enregistré" }).waitFor({ timeout: 15000 });
  if (shots) copyFileSync(`${dir}/Telechargements/Vers le sommet.png`, `${shots}/claude-export.png`);
  step("storyboard affiché en direct, sans recouvrement");

  await p.locator(".toast button", { hasText: "Annuler" }).last().click(); await until("suite annulée", async () => (await alive(sb.tableau)).length === 4);
  await p.locator(".top .txt.on", { hasText: "Claude" }).click(); await p.locator(".claude .log .row").first().waitFor(); await shot("claude-4-panneau");
  assert.equal(await p.locator(".claude .seg .on").innerText(), "Lire et dessiner"); await p.locator(".claude .seg button", { hasText: "Aucun accès" }).click(); await until("accès retiré", async () => (await p.locator(".top .txt.on", { hasText: "Claude" }).count()) === 0);
  await assert.rejects(c.use("lire_tableau", { tableau: sb.tableau }), /non autorisé/);
  await p.getByText("Couper l'accès").click(); await p.getByText("Relier Claude").waitFor(); await shot("claude-5-eteint"); await assert.rejects(c.use("lister_tableaux"), /n'a pas activé/); await p.keyboard.press("Escape");
  step("panneau : accès, journal, annulation, coupure");

  await app.rpc("claude_set", { on: true }); await p.evaluate((b) => crea.S && fetch("/rpc/open", { method: "POST", body: JSON.stringify({ id: b }) }), film);
  await c.use("montrer_tableau", { tableau: film }); await until("film ouvert", async () => (await p.locator(".crumb.now").innerText()) === "Film"); await sleep(400); await shot("claude-6-cartes");
  const { l: real } = await gaps(), est = Object.fromEntries((await c.use("lire_tableau", { tableau: film })).cartes.map((x) => [x.id, x]));
  for (const r of real) { const e = est[r.i]; if (e.h < r.h - 12 || e.h > r.h * 1.6 + 30) console.log(`      hauteur estimée de ${r.t} : ${e.h} pour ${Math.round(r.h)}`); }
  // Couper l'application : Claude reçoit une explication, pas un silence.
  app.stop(); await sleep(200); await assert.rejects(c.use("lister_tableaux"), /pas ouvert/); c.stop();
  assert.deepEqual(errors, []); step("aucune erreur, application fermée expliquée à Claude");
} catch (e) { console.log("ARRÊT " + e.stack); process.exitCode = 1; }
await browser?.close(); cleanup(); process.exit();
