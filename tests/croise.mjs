// Passage de la version précédente à celle-ci, dans les deux sens : ancienne application avec le nouveau serveur,
// et salles créées sur l'ancien serveur puis rouvertes par le nouveau.
// Usage : PRECEDENTE=<dépôt de la version précédente, déjà construit>/ node croise.mjs
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { relay, eteindre, instance, until, cleanup, sleep, tmp } from "./lib.mjs";
const old = process.env.PRECEDENTE;
if (!old) { console.log("  --  PRECEDENTE absente, essai sauté"); process.exit(0); }
const step = (t) => console.log("  ok  " + t);
const note = (x, b, id) => x.rpc("apply", { groups: [{ b, ops: [{ o: "new", id, v: { type: "note", x: 0, y: 0, text: id } }] }] });
const has = (x, b, id) => async () => !!(await x.rpc("items", { b, ids: [id] }))[id];
const vieille = (port, dir) => instance(port, dir, old + "target/debug/creanote-dev", old + "ui/dist");
try {
  const etat = tmp(), r0 = await relay(8806, old, {}, etat);
  const [a, b] = await Promise.all([vieille(7790), vieille(7791)]);
  await a.rpc("relay", { url: r0, key: "cle-test" });
  const T = await a.rpc("new_board", { title: "Avant" }); await note(a, T, "n1");
  const sh = await a.rpc("share", { b: T }); await b.rpc("join", { link: sh.editor }); await until("partage d'avant", has(b, T, "n1"));
  eteindre(8806); await sleep(1500);
  await note(b, T, "hors-ligne");

  const r = await relay(8806, undefined, { OPEN: "1" }, etat);
  await until("le partage reprend", has(a, T, "hors-ligne"), 90000);
  await note(a, T, "n2"); await until("dans l'autre sens", has(b, T, "n2"));
  step("les anciennes applications continuent avec le nouveau serveur, sur les mêmes salles");

  a.stop(); await sleep(400);
  const a2 = await instance(7790, a.dir, undefined, undefined, r);
  await note(a2, T, "maj"); await until("application mise à jour", has(b, T, "maj"), 30000);
  step("l'application mise à jour garde son partage avec une ancienne");

  const L = await a2.rpc("new_board", { title: "Libre" }); await note(a2, L, "l1");
  await a2.rpc("relay", { url: "", key: "" });
  const lib = await a2.rpc("share", { b: L }); await b.rpc("join", { link: lib.editor });
  await until("salle sans clé, ancienne application", has(b, L, "l1"));
  await note(b, L, "l2"); await until("retour", has(a2, L, "l2"));
  step("une ancienne application rejoint un partage fait sans clé");

  const u = (await a2.rpc("people", { project: sh.project })).list, me = (await a2.rpc("init")).me;
  await a2.rpc("relay", { url: r, key: "cle-test" });
  await a2.rpc("revoke", { project: sh.project, out: u.filter((p) => p.u !== (me?.u ?? me)).map((p) => p.u), keep: [] });
  await until("ancienne application retirée", async () => (await b.rpc("open", { id: T })).gone, 30000);
  step("avec la clé, on ferme encore une salle d'avant");

  const fermer = spawnSync("node", ["fermer.mjs", lib.reader], { cwd: new URL("../relay", import.meta.url), env: { ...process.env, CREATE_KEY: "cle-test" }, input: "oui\n", encoding: "utf8" });
  assert.match(fermer.stdout, /effacé du serveur/);
  await until("partage signalé fermé", async () => (await b.rpc("open", { id: L })).gone, 30000);
  step("un partage signalé se ferme avec son seul lien");
} catch (e) { console.error(e); process.exitCode = 1; } finally { cleanup(); }
