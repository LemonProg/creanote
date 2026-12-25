// Tout ce qu'une personne fait à la main, fait par Claude : images, fichiers, liens, lieux, tâches, tableurs, rangement.
// Usage : node claude-gestes.mjs [dossier des captures]
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { instance, until, cleanup, sleep, tmp } from "./lib.mjs";
import { claude, svg } from "./claude-outils.mjs";
const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
const step = (t) => console.log("  ok  " + t);

// Un petit site, servi depuis cette machine : photos, page avec image principale, page lente et adresse cassée.
process.env.CREANOTE_WEB_LOCAL = "1";
let browser, photos = {};
const site = createServer((q, r) => {
  if (photos[q.url]) return r.writeHead(200, { "content-type": "image/png" }).end(photos[q.url]);
  if (q.url === "/article") return r.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<title>Lumière du matin</title><meta property="og:title" content="Lumière du matin"><meta property="og:description" content="Dix cadrages à l'aube."><meta property="og:image" content="/mer.png">`);
  r.writeHead(404).end("non");
});
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const draw = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  for (const [n, a, b] of [["mer", "#0b3d5c", "#f2a65a"], ["foret", "#17351f", "#c9d68b"], ["ville", "#2b2140", "#e0607e"]]) {
    await draw.setContent(`<body style="margin:0;height:900px;background:linear-gradient(${b},${a} 62%)"><div style="position:absolute;left:1050px;top:280px;width:200px;height:200px;border-radius:50%;background:#fff3d6"></div>`);
    photos[`/${n}.png`] = await draw.screenshot();
  }
  await new Promise((ok) => site.listen(0, "127.0.0.1", ok)); const web = `http://127.0.0.1:${site.address().port}`;

  const dir = tmp(), mac = tmp(), app = await instance(4622, dir), { home } = await app.rpc("init"), c = claude(dir);
  writeFileSync(`${mac}/Forêt de nuit.png`, photos["/foret.png"]); writeFileSync(`${mac}/devis.txt`, "Total 1 200");
  await app.rpc("claude_set", { on: true });
  // « r » compte les frappes d'un texte : il ne dit rien de son contenu.
  const items = async (b) => (await app.rpc("open", { id: b })).items, alive = async (b) => Object.values(await items(b)).filter((v) => !v.del).map((v) => JSON.parse(JSON.stringify(v, (k, x) => (k === "r" && typeof x === "number" ? undefined : x))));
  const read = (b) => c.use("lire_tableau", { tableau: b });
  // Annuler doit rendre le tableau exactement comme avant.
  const undone = async (b, f) => { const was = JSON.stringify(await alive(b)); const r = await f(); assert.notEqual(JSON.stringify(await alive(b)), was); await c.use("annuler"); assert.equal(JSON.stringify(await alive(b)), was); return r; };

  // La demande de départ : un storyboard avec des images existantes, sans rien redessiner.
  const plans = [{ image: `${web}/mer.png`, cadrage: "Plan large", duree: "4 s", description: "Le soleil sort de l'eau." }, { image: `${mac}/Forêt de nuit.png`, description: "La forêt s'éveille." }, { image: `${web}/article`, description: "L'image d'une page web." }, { image: `${web}/perdue.png`, description: "Image introuvable." }, { image: `file://${mac}/For%C3%AAt%20de%20nuit.png`, description: "Un chemin de fichier." }];
  const t0 = Date.now(), sb = await c.use("storyboard", { titre: "Aube", plans }), size = JSON.stringify(plans).length;
  assert.equal(sb.plans.length, 5); assert.deepEqual(sb.non_charges.map((x) => [x.plan, x.raison]), [[4, "Le site a refusé (404)."]]);
  const sbi = await alive(sb.tableau); assert.deepEqual(sbi.map((v) => v.type).sort(), ["image", "image", "image", "image", "sketch"]);
  const mer = sbi.find((v) => v.cap.d[0][0] === "Plan 1"); assert.deepEqual([mer.nw, mer.nh, mer.mime, mer.name], [1600, 900, "image/png", "mer.png"]);
  step(`storyboard de 5 plans avec de vraies images, ${size} caractères envoyés, ${Date.now() - t0} ms`);

  const { tableau: b } = await c.use("creer_tableau", { titre: "Tout" });
  const add = async (...cartes) => c.use("ajouter_cartes", { tableau: b, cartes });
  const made = await add({ type: "image", ref: "mer", source: `${web}/mer.png`, titre: "La mer", legende: "Vue du **port**", etiquettes: ["Décor"], reaction: "👍", verrouillee: false },
    { type: "fichier", source: `${mac}/devis.txt`, legende: "Le devis" }, { type: "lien", url: `${web}/article` }, { type: "lien", url: "https://example.com/x", titre: "Sans aperçu", apercu: false },
    { type: "note", ref: "n", texte: "Bonjour [site](https://example.com)", couleur: "jaune", groupe: "duo", echeance: "2027-01-05T14:30", rappel: 60 }, { type: "note", ref: "m", texte: "Avec elle", groupe: "duo" },
    { type: "taches", titre: "Tournage", taches: [{ texte: "Louer", echeance: "2027-01-31", repetition: "mois", assigne: "moi" }, { texte: "Sous-tâche", retrait: 1 }, "Simple"] },
    { type: "commentaire", sur: "mer", texte: "Belle lumière." }, { type: "raccourci", tableau: sb.tableau }, { type: "ligne", de: "mer", vers: "n", pointilles: true, double_fleche: true, epaisseur: 3, couleur: "rouge" }, { type: "note", texte: "Réserve", colonne: "a_trier" });
  assert.equal(made.non_charges, undefined); let v = await read(b); const by = (f) => v.cartes.find(f), im = by((x) => x.titre === "La mer.png" || x.nom === "La mer.png") ?? by((x) => x.type === "image");
  assert.deepEqual([im.etiquettes, im.reactions, im.legende.trim(), im.dimensions], [["Décor"], ["👍"], "Vue du **port**", "1600x900"], JSON.stringify(im));
  const link = by((x) => x.titre === "Lumière du matin"); assert.equal(link.description, "Dix cadrages à l'aube."); assert.ok((await items(b))[link.id].prev);
  const todo = by((x) => x.titre === "Tournage"); assert.deepEqual([todo.cartes[0].echeance, todo.cartes[0].repetition, todo.cartes[0].assigne, todo.cartes[1].retrait], ["2027-01-31", "mois", "moi", 1], JSON.stringify(todo));
  const note = by((x) => x.texte?.startsWith("Bonjour")); assert.deepEqual([note.echeance, note.rappel, note.couleur], ["2027-01-05T14:30", 60, "jaune"]); assert.equal(note.groupe, by((x) => x.texte === "Avec elle").groupe);
  assert.equal(v.a_trier[0].texte, "Réserve"); assert.match(JSON.stringify(v), /Claude :.*Belle lumière/); assert.ok(by((x) => x.type === "raccourci"));
  const wrong = JSON.stringify(await alive(b));
  for (const [k, e] of [[{ type: "note", texte: "x", couleurs: "bleu" }, /Champ inconnu : couleurs/], [{ type: "image", source: "/etc/passwd" }, /Rien n'a pu être chargé/], [{ type: "image", source: `${web}/perdue.png` }, /404/], [{ type: "tache", texte: "seule" }, /liste/], [{ type: "note", texte: "x", assigne: "Zoé" }, /ne convient pas/], [{ type: "raccourci", tableau: home }, /non autorisé/], [{ type: "image", source: `carte:${home}/x` }, /non autorisé/]]) await assert.rejects(add(k), e);
  assert.equal(JSON.stringify(await alive(b)), wrong);
  await undone(b, () => add({ type: "image", source: `carte:${b}/${im.id}` }, { type: "image", source: `${web}/perdue.png` }));
  step("images, fichiers, liens avec aperçu, tâches datées, commentaire, raccourci, réglages ; demandes fautives sans trace");

  const edit = (...changements) => c.use("modifier_cartes", { tableau: b, changements });
  for (const ch of [{ id: im.id, source: `${web}/ville.png` }, { id: im.id, rotation: 90, recadrage: { x: 10, y: 10, largeur: 50, hauteur: 50 }, bande: "bleu", etiquettes: [] }, { id: note.id, plan: "derriere", verrouillee: true }, { id: note.id, groupe: "", echeance: "" }, { id: todo.cartes[2].id, rang: 1 }, { id: todo.cartes[0].id, fait: true }, { id: note.id, colonne: "a_trier" }, { id: v.a_trier[0].id, x: 900, y: 900 }, { id: note.id, convertir: "taches" }, { id: todo.id, convertir: "note" }, { id: note.id, convertir: "document" }, { id: link.id, url: "https://example.com/y", apercu: false }, { id: v.lignes[0].id, vers: todo.id, texte: "suite", courbe: { x: 40, y: 20 } }]) await undone(b, () => edit(ch)).catch((e) => { e.message = JSON.stringify(ch) + " " + e.message; throw e; });
  await edit({ id: todo.cartes[0].id, fait: true }); v = await read(b); const suite = by((x) => x.titre === "Tournage").cartes; assert.deepEqual(suite.map((x) => [x.texte, !!x.fait, x.echeance]), [["Louer", true, "2027-01-31"], ["Louer", false, "2027-02-28"], ["Sous-tâche", false, undefined], ["Simple", false, undefined]]);
  await edit({ id: note.id, verrouillee: true }); await assert.rejects(edit({ id: note.id, texte: "x" }), /verrouillée/); await edit({ id: note.id, verrouillee: false });
  const vide = (await add({ type: "croquis" })).cartes[0].id; await edit({ id: vide, source: `${web}/foret.png` }); assert.equal((await items(b))[vide].type, "image");
  step("chaque réglage changé puis annulé à l'identique");

  const tab = (await add({ type: "tableur", titre: "Budget", lignes: [["Poste", "€"], ["Décor", "1200"], ["Total", "=SOMME(B2:B2)"]] })).cartes[0].id;
  await c.use("modifier_tableur", { tableau: b, carte: tab, inserer: [{ ligne: 3 }], cellules: [{ case: "A3", valeur: "Casting" }, { case: "B3", valeur: 800, type: "monnaie" }, { case: "A1", gras: true, fond: "ciel" }] });
  v = await read(b); assert.equal(by((x) => x.id === tab).lignes[2][0], "Casting"); await undone(b, () => c.use("modifier_tableur", { tableau: b, carte: tab, supprimer: [{ colonne: "A" }] }));
  await c.use("dessiner", { tableau: b, carte: im.id, traits: [{ forme: "ellipse", points: [[60, 25], [85, 60]], couleur: "#d64545" }, { forme: "fleche", points: [[20, 85], [60, 55]], epaisseur: 3, couleur: "#ffffff" }] });
  await undone(b, () => c.use("dessiner", { tableau: b, traits: [{ forme: "etoile", points: [[1500, 100], [1600, 200]], pleine: true }] })); await undone(b, () => c.use("dessiner", { tableau: b, carte: im.id, effacer: true }));
  assert.ok((await c.use("couleurs_image", { tableau: b, carte: im.id })).couleurs.length >= 2);
  for (const comment of ["grille", "rangee", "gauche", "milieu", "repartir_hauteur", "relier"]) await undone(b, () => c.use("ranger_cartes", { tableau: b, comment, cartes: [im.id, note.id, link.id] })); await undone(b, () => c.use("ranger_cartes", { tableau: b, comment: "colonne", titre: "Ensemble", cartes: [note.id, tab] }));
  await c.use("ranger_cartes", { tableau: b, comment: "grille", par_ligne: 4, espace: 30 });
  step("tableur, annotations, couleurs d'une image, rangement");

  const { tableau: d } = await c.use("creer_tableau", { titre: "Ailleurs" }); const here = JSON.stringify(await alive(b));
  await c.use("deplacer_cartes", { tableau: b, vers: d, cartes: [note.id, todo.id] }); assert.equal((await read(d)).cartes.length, 2); assert.ok(!(await read(b)).cartes.some((x) => x.id === note.id));
  await c.use("annuler"); assert.equal((await alive(d)).length, 0); assert.deepEqual(JSON.parse(here).map((x) => JSON.stringify(x)).sort(), (await alive(b)).map((x) => JSON.stringify(x)).sort());
  await undone(d, () => c.use("deplacer_cartes", { tableau: b, vers: d, cartes: [im.id], copier: true }));
  await c.use("supprimer_cartes", { tableau: b, cartes: [im.id] }); const bin = (await c.use("corbeille", { tableau: b })).corbeille; assert.ok(bin.some((x) => x.id === im.id)); await c.use("corbeille", { tableau: b, restaurer: [im.id] }); assert.ok((await read(b)).cartes.some((x) => x.id === im.id));
  await c.use("versions", { tableau: b, garder: "Avant" }); const ver = (await c.use("versions", { tableau: b })).versions; assert.equal(ver[0].nom, "Avant");
  const old = await c.use("versions", { tableau: b, rouvrir: ver[0].id }); assert.ok((await read(old.tableau)).cartes.length > 5); await c.use("annuler"); await assert.rejects(read(old.tableau));
  await c.use("modifier_tableau", { tableau: b, titre: "Tout, en mieux", couleur: "vert", icone: "camera", modele: true }); const cop = await c.use("creer_tableau", { titre: "Copie", copie_de: b }); assert.equal((await read(cop.tableau)).cartes.length, (await read(b)).cartes.length);
  assert.ok((await c.use("lister_tableaux")).tableaux.find((x) => x.titre === "Tout, en mieux").modele); await c.use("annuler"); await assert.rejects(read(cop.tableau));
  step("déplacer, copier, corbeille, versions, modèle, chacun annulable");

  await c.use("modifier_tableau", { tableau: b, modele: false }); // les tâches d'un modèle ne sont pas à faire
  // Un tableau interdit ne se devine ni par la recherche, ni par les tâches, ni par une copie.
  const secret = await app.rpc("new_board", { title: "Secret" }); await app.rpc("apply", { groups: [{ b, ops: [{ o: "new", id: "zs", v: { type: "board", ref: secret, x: 0, y: 5000 } }] }, { b: secret, ops: [{ o: "new", id: "zn", v: { type: "note", x: 0, y: 0, text: "Louer un coffre", due: 1 } }] }] }); await app.rpc("claude_set", { b: secret, level: 0 });
  const found = await c.use("rechercher", { texte: "louer" }); assert.ok(found.cartes.length >= 1 && !JSON.stringify(found).includes("coffre")); assert.ok((await c.use("rechercher", { texte: "", etiquette: "décor" })).cartes.length); assert.ok(!JSON.stringify(await c.use("rechercher", { texte: "Secret" })).includes(secret));
  const tasks = await c.use("lister_taches"); assert.ok(tasks.taches.some((x) => x.texte === "Louer") && !JSON.stringify(tasks).includes("coffre"));
  for (const [n, a] of [["creer_tableau", { titre: "x", copie_de: b }], ["exporter", { tableau: b, format: "creanote" }], ["deplacer_cartes", { tableau: b, vers: d, cartes: ["zs"], copier: true }], ["exporter", { tableau: secret, format: "md" }], ["corbeille", { tableau: secret }], ["versions", { tableau: secret }]]) await assert.rejects(c.use(n, a), /accès|autorisé/, n);
  await app.rpc("claude_set", { b: d, level: 1 }); for (const [n, a] of [["modifier_tableau", { tableau: d, titre: "x" }], ["dessiner", { tableau: d, traits: [] }], ["ranger_cartes", { tableau: d, comment: "grille" }], ["versions", { tableau: d, garder: "x" }], ["deplacer_cartes", { tableau: b, vers: d, cartes: [note.id] }]]) await assert.rejects(c.use(n, a), /lecture seule/, n);
  for (const format of ["md", "docx", "zip"]) { const { fichier } = await c.use("exporter", { tableau: b, format }); assert.ok(existsSync(fichier), fichier); } assert.match(readFileSync((await c.use("exporter", { tableau: sb.tableau, format: "md" })).fichier, "utf8"), /soleil/);
  step("recherche, tâches, export ; aucune fuite d'un tableau interdit");

  // À l'écran : rien ne se recouvre, tout s'affiche.
  const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })).newPage(), errors = []; p.on("pageerror", (e) => errors.push(e.stack));
  await p.goto(app.url); await p.waitForSelector("body.ready"); await p.getByText("C'est parti").click({ timeout: 2000 }).catch(() => {});
  for (const [t, n, name] of [[sb.tableau, 4, "gestes-1-storyboard"], [b, 1, "gestes-2-cartes"]]) {
    await c.use("montrer_tableau", { tableau: t }); await until("images affichées", () => p.evaluate((n) => { const l = [...document.querySelectorAll(".picture img")]; return l.length >= n && l.every((i) => i.complete && i.naturalWidth > 0); }, n));
    await p.evaluate(() => crea.C.fit(undefined, false)); await sleep(500); if (shots) await p.screenshot({ path: `${shots}/${name}.png` });
    if (t === sb.tableau) assert.deepEqual(await p.evaluate(() => { const { S, C } = crea, l = [...S.board.items].filter(([, v]) => !v.del && !v.in && v.type !== "line").map(([i]) => C.rect(i)); return l.filter((a, i) => l.some((b, j) => i < j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)); }), []);
  }
  assert.deepEqual(errors, []); c.stop(); step("affiché dans l'application, sans recouvrement ni erreur");
} catch (e) { console.log("ARRÊT " + e.stack); process.exitCode = 1; }
await browser?.close(); site.close(); cleanup(); process.exit();
