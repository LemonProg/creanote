// Retrait d'un collaborateur : ceux qui restent suivent seuls, la personne retirée ne reçoit plus rien.
// ANCIENNE=<binaire 0.1.1> et ANCIEN_RELAIS=<dépôt 0.1.1>/ ajoutent les essais de compatibilité.
import assert from "node:assert/strict";
import { relay, instance, until, cleanup, sleep } from "./lib.mjs";
const { ANCIENNE, ANCIEN_RELAIS } = process.env;
const put = (x, board, id, v) => x.rpc("apply", { groups: [{ b: board, ops: [{ o: "new", id, v }] }] });
const set = (x, board, id, k, v) => x.rpc("apply", { groups: [{ b: board, ops: [{ o: "set", id, k, v }] }] });
const item = async (x, board, id) => (await x.rpc("items", { b: board, ids: [id] }))[id];
const has = (x, b, id) => async () => !!(await item(x, b, id));
const names = async (x, project) => (await x.rpc("people", { project })).list.map((p) => p.name).sort().join();
const project = async (x, b) => (await x.rpc("open", { id: b })).project;
const tiles = async (x, b) => Object.values((await x.rpc("open", { id: (await x.rpc("init")).home })).items).filter((v) => v.ref === b).length;
const step = (t) => console.log("  ok  " + t);
try {
  const [r, a, sam, bo, lea, max] = await Promise.all([relay(8793), ...[7721, 7722, 7723, 7724, 7725].map((p) => instance(p))]);
  const vieux = ANCIENNE && (await instance(7726, undefined, ANCIENNE));
  for (const [x, name] of [[a, "Ana"], [sam, "Sam"], [bo, "Bo"], [lea, "Lea"], [max, "Max"], [vieux, "Vic"]]) if (x) await x.rpc("me", { name, color: "#a00" });
  await a.rpc("relay", { url: r, key: "cle-test" });
  const T = await a.rpc("new_board", { title: "Projet secret" }), S = await a.rpc("new_board", { title: "Sous-tableau" });
  await put(a, T, "t", { type: "board", ref: S, x: 0, y: 0 });
  await put(a, T, "n1", { type: "note", x: 1, y: 1, text: "bonjour" });
  const add = async (x, board, id, size) => { const f = (await (await fetch(`${x.url}/bytes/add_file?name=${id}.bin`, { method: "POST", body: Buffer.alloc(size, id) })).json()).ok; await put(x, board, id, { type: "file", x: 1, y: 1, ...f }); return f.file; };
  const file = await add(a, S, "f1", 2_000_000);
  const sh = await a.rpc("share", { b: T }), P1 = sh.project;
  for (const x of [sam, bo, max, vieux]) if (x) await x.rpc("join", { link: sh.editor });
  await lea.rpc("join", { link: sh.reader });
  for (const x of [sam, bo, max, lea, vieux]) if (x) await until("projet reçu", has(x, T, "n1"));
  await until("fichier reçu", async () => (await fetch(`${bo.url}/file/${file}`)).ok);
  const all = ["Bo", "Lea", "Max", "Sam", ...(vieux ? ["Vic"] : [])].join();
  await until("liste complète", async () => (await names(a, P1)) === all);
  const list = (await a.rpc("people", { project: P1 })).list, u = (n) => list.find((p) => p.name === n).u;
  assert.equal(list.find((p) => p.name === "Lea").role, "reader");
  if (vieux) assert.equal(list.find((p) => p.name === "Vic").ready, false);
  step("liste des personnes, lecture seule comprise");

  await assert.rejects(sam.rpc("revoke", { project: P1, out: [u("Bo")], keep: [] }), /Seule la personne/);
  // Max part hors ligne et continue à travailler ; il manquera deux changements de clé.
  max.stop();
  // Un fichier que seul Sam a, et des modifications en cours pendant le retrait.
  const f2 = await add(sam, S, "f2", 1_500_000);
  const keep = ["Sam", "Lea", "Max"].map(u);
  let writing = true;
  const typing = (async () => { let n = 0; while (writing) { await put(sam, S, "s" + n++, { type: "note", x: n, y: 0, text: "" + n }); await sleep(15); } return n; })();
  await sleep(150);
  await a.rpc("revoke", { project: P1, out: [u("Bo")], keep });
  await sleep(500); writing = false;
  const n = await typing, P2 = await project(a, T);
  assert.notEqual(P2, P1);
  await until("Sam suit", async () => (await project(sam, T)) === P2);
  await until("Lea suit", async () => (await project(lea, T)) === P2);
  for (const x of [a, lea]) await until("rien de perdu", async () => { const got = await x.rpc("items", { b: S, ids: [...Array(n).keys()].map((i) => "s" + i) }); return Object.values(got).every(Boolean); });
  await until("fichier de Sam chez Lea", async () => (await fetch(`${lea.url}/file/${f2}`)).ok);
  step(`retrait pendant que Sam écrit : ${n} notes, aucune perdue`);

  await until("Bo prévenu", async () => (await bo.rpc("open", { id: T })).gone);
  assert.equal((await bo.rpc("share_info", { b: T })).gone, true);
  await put(a, T, "apres", { type: "note", x: 5, y: 5, text: "secret" });
  await put(bo, T, "intrus", { type: "note", x: 5, y: 5, text: "je suis là" });
  await until("Sam reçoit la suite", has(sam, T, "apres")); await until("Lea reçoit la suite", has(lea, T, "apres"));
  await sleep(1200);
  assert.equal(await item(bo, T, "apres"), null);
  for (const x of [a, sam, lea]) assert.equal(await item(x, T, "intrus"), null);
  assert.ok(await item(bo, T, "n1"));
  step("Bo ne reçoit plus rien et ne peut plus rien envoyer, sa copie reste");

  await assert.rejects(bo.rpc("join", { link: sh.editor }), /plus valable/);
  const neuf = await instance(7727); await neuf.rpc("me", { name: "Zoé", color: "#a00" });
  for (const link of [sh.editor, sh.reader]) await assert.rejects(neuf.rpc("join", { link }), /plus valable/);
  assert.equal((await fetch(`${r}/r/${P1}/move`, { method: "POST", body: "{}" })).status, 401);
  assert.equal((await fetch(`${r}/r/${P2}/cards`)).status, 401);
  step("les anciennes invitations sont refusées");

  assert.equal((await a.rpc("open", { id: T })).members[u("Bo")].out, true);
  assert.ok(!(await names(a, P2)).includes("Bo"));

  // Second changement, sans retirer personne : Max, toujours absent, doit y survivre.
  assert.ok((await names(a, P2)).includes("Max"));
  await until("Sam et Lea inscrits", async () => (await a.rpc("people", { project: P2 })).list.filter((p) => p.ready).length === 3);
  await a.rpc("revoke", { project: P2, out: [], keep });
  const P3 = await project(a, T);
  await until("Sam suit encore", async () => (await project(sam, T)) === P3);
  const max2 = await instance(7728, max.dir);
  await put(max2, T, "horsligne", { type: "note", x: 9, y: 9, text: "écrit sans réseau" });
  await until("Max rattrape deux clés", async () => (await project(max2, T)) === P3, 20000);
  await until("suite chez Max", has(max2, T, "apres")); await until("note de Max", has(a, T, "horsligne"));
  step("une personne absente pendant deux changements revient seule, avec ses modifications");

  // Bo est invité de nouveau, en lecture seule.
  const back = await a.rpc("share_info", { b: T });
  await bo.rpc("join", { link: back.reader });
  await until("Bo revient", has(bo, T, "apres"));
  const again = await bo.rpc("open", { id: T });
  assert.deepEqual([again.gone, again.role, await tiles(bo, T)], [false, "reader", 1]);
  await until("Bo listé", async () => (await names(a, P3)).includes("Bo"));
  assert.equal(await item(a, T, "intrus"), null);
  step("réinviter la personne remet le projet à sa place");

  // Redémarrage : l'état retiré est conservé.
  await a.rpc("revoke", { project: P3, out: [u("Bo")], keep });
  await until("Bo retiré à nouveau", async () => (await bo.rpc("open", { id: T })).gone);
  bo.stop(); await sleep(200);
  const bo2 = await instance(7729, bo.dir); await sleep(500);
  assert.equal((await bo2.rpc("open", { id: T })).gone, true);
  await bo2.rpc("leave", { project: P3 });
  assert.equal((await bo2.rpc("open", { id: T })).project, null);
  step("l'état survit au redémarrage, la copie peut devenir personnelle");

  if (vieux) {
    assert.equal(await item(vieux, T, "apres"), null);
    vieux.stop(); await sleep(200);
    const maj = await instance(7730, vieux.dir);
    await until("ancienne version mise à jour", async () => (await maj.rpc("open", { id: T })).gone);
    await maj.rpc("join", { link: (await a.rpc("share_info", { b: T })).editor });
    await until("Vic revient", has(maj, T, "apres")); assert.equal(await tiles(maj, T), 1);
    const v2 = await instance(7731, undefined, ANCIENNE);
    await v2.rpc("join", { link: (await a.rpc("share_info", { b: T })).editor });
    await until("0.1.1 dans un projet récent", has(v2, T, "apres"));
    await put(v2, T, "vieille", { type: "note", x: 1, y: 1, text: "de la 0.1.1" });
    await until("modification de la 0.1.1", has(a, T, "vieille"));
    step("la 0.1.1 travaille avec la nouvelle version, et se remet à jour sans doublon");
  }
  if (ANCIEN_RELAIS) {
    const r2 = await relay(8795, ANCIEN_RELAIS), c = await instance(7732), d = await instance(7733);
    await c.rpc("me", { name: "C", color: "" }); await d.rpc("me", { name: "D", color: "" });
    await c.rpc("relay", { url: r2, key: "cle-test" });
    const B = await c.rpc("new_board", { title: "Ancien relais" }); await add(c, B, "f3", 1000);
    const i = await c.rpc("share", { b: B }); await d.rpc("join", { link: i.reader });
    await until("échange", has(d, B, "f3"));
    await assert.rejects(c.rpc("revoke", { project: i.project, out: [], keep: [] }), /mis à jour/);
    await put(c, B, "x", { type: "note", x: 0, y: 0, text: "suite" }); await until("le projet continue", has(d, B, "x"));
    step("la nouvelle version marche avec un serveur pas encore mis à jour");
  }
  console.log("retrait d'accès : tout est bon");
} catch (e) { console.error(e); process.exitCode = 1; } finally { cleanup(); }
