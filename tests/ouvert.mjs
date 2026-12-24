// Un inconnu, sans clé ni réglage : il partage, montre une page, retire quelqu'un. Puis les limites du serveur ouvert.
import assert from "node:assert/strict";
import { relay, instance, until, cleanup, sleep } from "./lib.mjs";
const put = (x, board, id, v) => x.rpc("apply", { groups: [{ b: board, ops: [{ o: "new", id, v }] }] });
const has = (x, b, id) => async () => !!(await x.rpc("items", { b, ids: [id] }))[id];
const add = async (x, b, id, size) => { const f = (await (await fetch(`${x.url}/bytes/add_file?name=${id}.bin`, { method: "POST", body: Buffer.alloc(size, id) })).json()).ok; await put(x, b, id, { type: "file", x: 1, y: 1, ...f }); return f.file; };
const step = (t) => console.log("  ok  " + t);
const post = (u, body, token) => fetch(u, { method: "POST", body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
const room = (c) => c.repeat(24), keys = { read: "r".repeat(43), write: "w".repeat(43), owner: "o".repeat(43) };
try {
  const [r, court, prive] = await Promise.all([relay(8811, undefined, { NEW_PER_DAY: 1000, ROOM_MB: 4, TOTAL_MB: 9 }), relay(8813, undefined, { SLEEP_DAYS: 0.00005, NEW_PER_DAY: 6 }), relay(8815, undefined, { OPEN: 0 })]);
  const open = (p, hub, dir) => instance(p, dir, undefined, undefined, hub);
  const [a, b, c] = await Promise.all([open(7811, r), open(7812, r), open(7813, r)]);
  for (const [x, name] of [[a, "Ana"], [b, "Bo"], [c, "Cléo"]]) await x.rpc("me", { name, color: "#a00" });

  const T = await a.rpc("new_board", { title: "Projet d'Ana" }); await put(a, T, "n1", { type: "note", x: 1, y: 1, text: "bonjour" });
  const sh = await a.rpc("share", { b: T });
  assert.equal(sh.url, r);
  await b.rpc("join", { link: sh.editor }); await c.rpc("join", { link: sh.reader });
  await until("Bo reçoit", has(b, T, "n1")); await until("Cléo reçoit", has(c, T, "n1"));
  await put(b, T, "n2", { type: "note", x: 1, y: 1, text: "salut" }); await until("Ana reçoit", has(a, T, "n2"));
  step("partager et rejoindre sans clé ni adresse");

  const F = await a.rpc("new_board", { title: "Fini" }); await put(a, F, "f1", { type: "note", x: 1, y: 1, text: "fin" });
  const fin = await a.rpc("share", { b: F }); await b.rpc("join", { link: fin.editor }); await until("Bo reçoit Fini", has(b, F, "f1"));
  await assert.rejects(b.rpc("unshare", { project: fin.project }), /Seule la personne/);
  await a.rpc("unshare", { project: fin.project });
  assert.equal((await a.rpc("share_info", { b: F })).shared, false); assert.ok(await has(a, F, "f1")());
  await until("Bo est prévenu", async () => (await b.rpc("open", { id: F })).gone); assert.ok(await has(b, F, "f1")());
  await assert.rejects(c.rpc("join", { link: fin.editor }), /plus valable/);
  assert.notEqual((await a.rpc("share", { b: F })).project, fin.project);
  step("arrêter un partage : effacé du serveur, chacun garde sa copie, on peut repartager");

  // Bo a toutes les clés du projet, mais n'en est pas propriétaire.
  const mv = `${r}/r/${sh.project}/move`, close = { since: 2 ** 53 - 1, boxes: [] };
  for (const t of ["", "x".repeat(43), "cle-fausse"]) assert.equal((await post(mv, close, t)).status, 401);
  await assert.rejects(b.rpc("revoke", { project: sh.project, out: [], keep: [] }), /Seule la personne/);
  await b.rpc("leave", { project: sh.project }).catch(() => {});
  const list = await until("liste", async () => { const l = (await a.rpc("people", { project: sh.project })).list; return l.length === 2 && l; });
  await a.rpc("revoke", { project: sh.project, out: [list.find((p) => p.name === "Bo").u], keep: [list.find((p) => p.name === "Cléo").u] });
  await put(a, T, "n3", { type: "note", x: 1, y: 1, text: "suite" }); await until("Cléo suit", has(c, T, "n3"));
  step("seule Ana peut retirer quelqu'un ou fermer la salle");

  const page = await a.rpc("page_on", { b: T }); assert.ok(page.link.startsWith(r + "/v/#"));
  await until("page en ligne", async () => { const i = await a.rpc("page_info", { b: T }); return i.online && !i.left; });
  await a.rpc("page_off", { b: T }); assert.equal((await a.rpc("page_info", { b: T })).on, false);
  assert.equal((await a.rpc("sync_start", { name: "Mac" })).account !== null, true);
  step("lien web et synchronisation du téléphone, sans clé");

  assert.equal((await post(`${r}/r/${room("a")}`, { ...keys, owner: undefined })).status, 400);
  assert.equal((await post(`${r}/r/${room("a")}`, keys, "mauvaise")).status, 401);
  assert.equal((await post(`${r}/r/${room("a")}`, keys)).status, 200);
  assert.equal((await post(`${r}/r/${room("a")}`, keys)).status, 409);
  assert.equal((await fetch(`${r}/r/${room("a")}/cards`, { headers: { authorization: `Bearer ${keys.owner}` } })).status, 401);
  assert.equal((await post(`${r}/r/${room("a")}/move`, close, "cle-test")).status, 200);
  step("salles prises, jetons mélangés et fermeture par la clé de création");

  // 4 Mo par salle, 9 Mo en tout.
  const heard = []; const ws = new WebSocket(a.url.replace("http", "ws") + "/events"); ws.onmessage = (m) => heard.push(JSON.parse(m.data)); await sleep(200);
  await add(a, T, "gros", 6_000_000); await until("manque de place signalé", () => heard.some((e) => e.t === "full"));
  await put(a, T, "n4", { type: "note", x: 1, y: 1, text: "le texte passe" }); await until("texte malgré tout", has(c, T, "n4"));
  step("salle pleine : le fichier attend, le texte continue");
  const part = Buffer.alloc(1_000_000, 1); let refused = 0;
  for (const l of "bcde") assert.equal((await post(`${r}/r/${room(l)}`, keys)).status, 200);
  for (const l of "bcde") { for (let i = 0; i < 3; i++) refused += (await fetch(`${r}/r/${room(l)}/f/${"f".repeat(24)}/${i}?n=9`, { method: "PUT", body: part, headers: { authorization: `Bearer ${keys.write}` } })).status === 413; }
  assert.ok(refused > 0); assert.equal((await post(`${r}/r/${room("z")}`, keys)).status, 507);
  const N = await b.rpc("new_board", { title: "Trop tard" }); await assert.rejects(b.rpc("share", { b: N }), /plein/);
  for (const l of "bcde") await post(`${r}/r/${room(l)}/move`, close, keys.owner);
  await until("place libérée", async () => (await post(`${r}/r/${room("y")}`, keys)).status !== 507);
  step("serveur plein : refus clair, puis reprise quand de la place se libère");

  await assert.rejects((async () => { const d = await open(7814, prive); const B = await d.rpc("new_board", { title: "x" }); await d.rpc("share", { b: B }); })(), /demande une clé/);
  step("serveur fermé : la clé reste nécessaire");

  // Salles effacées après 4 secondes sans visite.
  let [d, e] = await Promise.all([open(7815, court), open(7816, court)]);
  const D = await d.rpc("new_board", { title: "Vieux projet" }); await put(d, D, "v1", { type: "note", x: 1, y: 1, text: "ancien" });
  const f = await add(d, D, "vf", 1_500_000), s = await d.rpc("share", { b: D }); await e.rpc("join", { link: s.editor });
  await until("reçu", has(e, D, "v1")); await until("fichier", async () => (await fetch(`${e.url}/file/${f}`)).ok);
  await put(e, D, "v2", { type: "note", x: 1, y: 1, text: "par E" }); await until("reçu par D", has(d, D, "v2"));
  await sleep(300); d.stop(); e.stop();
  await until("salle effacée", async () => (await fetch(`${court}/r/${s.project}/moved`)).status === 404, 20000);
  await sleep(300);
  e = await open(7817, court, e.dir); await put(e, D, "v3", { type: "note", x: 1, y: 1, text: "pendant l'absence" }); await sleep(500);
  d = await open(7818, court, d.dir); await put(d, D, "v4", { type: "note", x: 1, y: 1, text: "retour" });
  await until("E retrouve D", has(e, D, "v4"), 40000); await until("D retrouve E", has(d, D, "v3"), 40000);
  const g = await open(7819, court); await g.rpc("join", { link: s.editor });
  for (const k of ["v1", "v2", "v3", "v4"]) await until("nouvel invité " + k, has(g, D, k)); await until("fichier renvoyé", async () => (await fetch(`${g.url}/file/${f}`)).ok);
  step("salle effacée après une longue absence : elle renaît, complète");
  let last; for (let i = 0; i < 8; i++) last = await post(`${court}/r/${String(i).repeat(24)}`, keys);
  assert.equal(last.status, 429); step("nombre de nouveaux partages limité par jour");
  console.log("serveur ouvert : tout est bon");
} catch (e) { console.error(e); process.exitCode = 1; } finally { cleanup(); }
