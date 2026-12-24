import assert from "node:assert/strict";
import { relay, instance, until, cleanup, sleep } from "./lib.mjs";
try {
  const [r, a, b, c] = await Promise.all([relay(), instance(7711), instance(7712), instance(7713)]);
  await a.rpc("me", { name: "Ana", color: "#a00" });
  await b.rpc("me", { name: "Bo", color: "#0a0" });
  const home = (await a.rpc("init")).home;
  const put = (x, board, id, v) => x.rpc("apply", { groups: [{ b: board, ops: [{ o: "new", id, v }] }] });
  const T = await a.rpc("new_board", { title: "Projet secret" });
  const S = await a.rpc("new_board", { title: "Sous-tableau" });
  await put(a, home, "t1", { type: "board", ref: T, x: 0, y: 0 });
  await put(a, T, "t2", { type: "board", ref: S, x: 0, y: 0 });
  await put(a, T, "n1", { type: "note", x: 10, y: 10, text: "bonjour" });
  const big = "x".repeat(2_500_000).replace(/x/g, () => String.fromCharCode(97 + Math.random() * 26));
  await put(a, S, "n2", { type: "note", x: 1, y: 1, text: big });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const f = (await (await fetch(`${a.url}/bytes/add_file?name=p.png`, { method: "POST", body: png })).json()).ok;
  assert.equal(f.w, 1);
  await put(a, S, "i1", { type: "image", x: 1, y: 1, ...f });

  await assert.rejects(a.rpc("relay", { url: "http://exemple.com", key: "k" }));
  await a.rpc("relay", { url: r, key: "mauvaise" });
  await assert.rejects(a.rpc("share", { b: T }), /refusé/);
  await a.rpc("relay", { url: r, key: "cle-test" });
  await assert.rejects(a.rpc("share", { b: home }), /privé/);
  const sh = await a.rpc("share", { b: T });
  await b.rpc("join", { link: sh.editor });
  await c.rpc("join", { link: sh.reader });

  const item = async (x, board, id) => (await x.rpc("items", { b: board, ids: [id] }))[id];
  const txt = async (x, board, id) => (await item(x, board, id))?.text.d.map((r) => r[0]).join("");
  await until("note reçue", async () => (await txt(b, T, "n1")) === "bonjour\n");
  await until("gros texte reçu", async () => (await txt(c, S, "n2")) === big + "\n", 30000);
  await until("fichier reçu", async () => (await fetch(`${c.url}/file/${f.file}`)).ok, 30000);
  const m = (await b.rpc("open", { id: T })).members;
  await until("membres", async () => Object.values((await a.rpc("open", { id: T })).members).some((x) => x.name === "Bo"));
  assert.ok(Object.values(m).some((x) => x.name === "Ana"));

  // Frappe simultanée dans la même note.
  const ra = await item(a, T, "n1"), rb = await item(b, T, "n1");
  await Promise.all([
    a.rpc("text", { b: T, id: "n1", k: "text", r: ra.text.r, d: [["Ana : bonjour\n", {}]] }),
    b.rpc("text", { b: T, id: "n1", k: "text", r: rb.text.r, d: [["bonjour de Bo\n", {}]] }),
  ]);
  await until("fusion", async () => (await txt(a, T, "n1")) === "Ana : bonjour de Bo\n" && (await txt(b, T, "n1")) === "Ana : bonjour de Bo\n" && (await txt(c, T, "n1")) === "Ana : bonjour de Bo\n");

  // Lecture seule.
  await assert.rejects(c.rpc("apply", { groups: [{ b: T, ops: [{ o: "set", id: "n1", k: "x", v: 5 }] }] }), /lecture seule/);

  // Annuler ne défait que mes propres actions.
  await a.rpc("apply", { groups: [{ b: T, ops: [{ o: "set", id: "n1", k: "x", v: 100 }] }] });
  await until("x", async () => (await item(b, T, "n1")).x === 100);
  await b.rpc("apply", { groups: [{ b: T, ops: [{ o: "set", id: "n1", k: "y", v: 200 }] }] });
  await until("y", async () => (await item(a, T, "n1")).y === 200);
  await a.rpc("undo");
  await until("annulation", async () => { const i = await item(b, T, "n1"); return i.x === 10 && i.y === 200; });

  // Hors ligne puis retour.
  b.stop();
  await a.rpc("apply", { groups: [{ b: T, ops: [{ o: "set", id: "n1", k: "color", v: "rose" }] }] });
  await sleep(300);
  const b2 = await instance(7714, b.dir);
  await until("rattrapage", async () => (await item(b2, T, "n1")).color === "rose");

  // Nouveau sous-tableau créé par un membre.
  const N = await b2.rpc("new_board", { title: "Par Bo" });
  await put(b2, T, "t9", { type: "board", ref: N, x: 0, y: 0 });
  await put(b2, N, "z", { type: "note", x: 0, y: 0, text: "chez Bo" });
  await until("sous-tableau", async () => (await txt(a, N, "z")) === "chez Bo\n");
  assert.equal((await a.rpc("info", { id: N })).title, "Par Bo");

  // Déplacement entre tableaux, annulé d'un coup.
  await a.rpc("transfer", { src: T, ids: ["n1"], dst: N, copy: false, set: { n1: { x: 7 } } });
  assert.equal(await item(a, T, "n1"), null);
  assert.equal((await item(a, N, "n1")).x, 7);
  await a.rpc("undo");
  assert.equal((await item(a, T, "n1")).x, 10);
  assert.equal(await item(a, N, "n1"), null);
  await assert.rejects(a.rpc("transfer", { src: home, ids: ["t1"], dst: S, copy: false }), /lui-même/);
  assert.ok((await a.rpc("search", { q: "bonj" })).items.length === 1);
  for (const format of ["md", "txt", "docx", "zip"]) await a.rpc("export", { b: S, format });
  console.log("synchronisation : tout est bon");
} catch (e) { console.error(e); process.exitCode = 1; } finally { cleanup(); }
