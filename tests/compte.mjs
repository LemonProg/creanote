// Mes appareils : tout l'accueil suit, les projets partagés aussi, et un appareil retiré ne lit plus rien.
import assert from "node:assert/strict";
import { relay, instance, until, cleanup, sleep } from "./lib.mjs";
try {
  const [r, mac, tel, bo] = await Promise.all([relay(8794), instance(7761), instance(7762), instance(7763)]);
  const put = (x, b, id, v) => x.rpc("apply", { groups: [{ b, ops: [{ o: "new", id, v }] }] });
  const set = (x, b, id, k, v) => x.rpc("apply", { groups: [{ b, ops: [{ o: "set", id, k, v }] }] });
  const item = async (x, b, id) => (await x.rpc("items", { b, ids: [id] }))[id];
  const txt = async (x, b, id) => (await item(x, b, id))?.text.d.map((r) => r[0]).join("").trim();
  const gone = async (x, b, id) => (await item(x, b, id)) === null;
  await mac.rpc("me", { name: "Nora", color: "#a00" }); await bo.rpc("me", { name: "Bo", color: "#0a0" });
  const home = (await mac.rpc("init")).home, board = async (title, dans, id) => { const b = await mac.rpc("new_board", { title }); await put(mac, dans, id, { type: "board", ref: b, x: 0, y: 0 }); return b; };
  const A = await board("Idées", home, "ka"), S = await board("Détails", A, "ks"), P = await board("Avec Bo", home, "kp"), PS = await board("Plans", P, "kps"), X = await board("Secret", home, "kx"), XS = await board("Sous secret", X, "kxs");
  await put(mac, S, "n", { type: "note", x: 0, y: 0, text: "privé" }); await put(mac, PS, "p", { type: "note", x: 0, y: 0, text: "commun" }); await put(mac, XS, "x", { type: "note", x: 0, y: 0, text: "jamais" });
  await mac.rpc("label", { name: "Urgent", color: "rouge" });
  await assert.rejects(mac.rpc("sync_start"), /serveur/);
  await mac.rpc("relay", { url: r, key: "cle-test" });
  await mac.rpc("share", { b: P }); const inv = (await mac.rpc("share_info", { b: P })).editor;
  await bo.rpc("join", { link: inv });
  await mac.rpc("keep_here", { b: X, on: true });
  await mac.rpc("sync_start", { name: "Mac" });
  assert.equal((await mac.rpc("info", { id: A })).shared, false);
  assert.equal((await mac.rpc("share_info", { b: A })).shared, false);
  assert.equal((await mac.rpc("open", { id: A })).project, null);

  const link = await mac.rpc("phone_link");
  await assert.rejects(tel.rpc("pair", { link: inv, name: "?" }), /pas celui/);
  await tel.rpc("pair", { link, name: "iPhone" });
  assert.equal((await tel.rpc("init")).home, home);
  await until("tableau privé", async () => (await txt(tel, S, "n")) === "privé");
  await until("projet partagé", async () => (await txt(tel, PS, "p")) === "commun");
  await until("mon nom", async () => (await tel.rpc("init")).me.name === "Nora");
  assert.equal((await tel.rpc("init")).labels[0].name, "Urgent");
  assert.equal((await tel.rpc("init")).me.id, (await mac.rpc("init")).me.id);
  assert.equal((await tel.rpc("open", { id: PS })).path.length, 3);
  await until("appareils", async () => (await mac.rpc("devices")).list.length === 2);
  await until("gardé ici", async () => (await tel.rpc("info", { id: X })).away === true);
  assert.ok(await gone(tel, XS, "x"), "un tableau gardé sur le Mac ne part pas");

  // Dans les deux sens, et chez Bo.
  await set(tel, S, "n", "color", "rose"); await until("retour", async () => (await item(mac, S, "n")).color === "rose");
  await set(tel, PS, "p", "color", "vert"); await until("chez Bo", async () => (await item(bo, PS, "p")).color === "vert");
  const N = await tel.rpc("new_board", { title: "Du téléphone" }); await put(tel, home, "kn", { type: "board", ref: N, x: 0, y: 0 }); await put(tel, N, "nn", { type: "note", x: 0, y: 0, text: "salut" });
  await until("nouveau tableau", async () => (await txt(mac, N, "nn")) === "salut");

  // Rangé dans un projet partagé depuis le Mac, puis repris depuis le téléphone.
  await mac.rpc("transfer", { src: home, ids: ["ka"], dst: P, copy: false });
  await until("Bo reçoit", async () => (await txt(bo, S, "n")) === "privé");
  await set(bo, S, "n", "x", 50); await until("téléphone suit", async () => (await item(tel, S, "n")).x === 50);
  assert.equal((await tel.rpc("info", { id: S })).shared, true);
  assert.equal((await tel.rpc("path", { id: S }).catch(() => tel.rpc("open", { id: S }).then((o) => o.path))).length, 4);
  await tel.rpc("transfer", { src: P, ids: ["ka"], dst: home, copy: false });
  await until("redevenu privé", async () => (await mac.rpc("info", { id: S })).shared === false && (await mac.rpc("info", { id: S })).away === undefined);
  await set(tel, S, "n", "x", 70); await until("suit encore", async () => (await item(mac, S, "n")).x === 70);
  await set(mac, S, "n", "x", 71); await until("et retour", async () => (await item(tel, S, "n")).x === 71);
  await sleep(500); assert.equal((await item(bo, S, "n")).x, 50, "Bo ne voit plus la suite");

  // Partager un tableau déjà synchronisé, avec son sous-tableau.
  await mac.rpc("share", { b: A }); await until("partagé aussi là-bas", async () => (await tel.rpc("info", { id: S })).shared && (await tel.rpc("info", { id: A })).shared);
  await set(tel, S, "n", "x", 80); await until("par le projet", async () => (await item(mac, S, "n")).x === 80);
  await mac.rpc("leave", { project: (await mac.rpc("open", { id: A })).project });
  await until("quitté partout", async () => !(await tel.rpc("info", { id: S })).shared);
  await set(tel, S, "n", "x", 90); await until("de nouveau privé", async () => (await item(mac, S, "n")).x === 90);

  // Nom et étiquettes.
  await tel.rpc("me", { name: "Nat", color: "#00a" }); await until("nom", async () => (await mac.rpc("init")).me.name === "Nat");
  await tel.rpc("label", { name: "Plus tard", color: "bleu" }); await until("étiquette", async () => (await mac.rpc("init")).labels.length === 2);

  // Bo est retiré : le téléphone suit la nouvelle clé.
  const pr = (await mac.rpc("open", { id: P })).project;
  await until("Bo connu", async () => (await mac.rpc("people", { project: pr })).list.some((x) => x.ready));
  await mac.rpc("revoke", { project: pr, out: (await mac.rpc("people", { project: pr })).list.map((x) => x.u), keep: [] });
  await set(mac, PS, "p", "x", 33); await until("nouvelle clé", async () => (await item(tel, PS, "p")).x === 33);
  await sleep(300); assert.notEqual((await item(bo, PS, "p")).x, 33);

  // Le carnet, plein de clés, ne sort jamais vers l'écran.
  await assert.rejects(mac.rpc("open", { id: "~compte" }));
  const all = JSON.stringify([await mac.rpc("search", { q: "" }), await mac.rpc("info", { id: "~compte" }).catch(() => 0)]);
  assert.ok(!all.includes("rejoindre/"), "le carnet reste caché");

  // Second téléphone, puis retrait du premier.
  const t2 = await instance(7764); await t2.rpc("pair", { link: await mac.rpc("phone_link"), name: "iPad" });
  await until("second appareil", async () => (await txt(t2, S, "n")) === "privé" && (await txt(t2, PS, "p")) === "commun");
  await until("trois appareils", async () => (await mac.rpc("devices")).list.length === 3);
  const lost = (await mac.rpc("devices")).list.find((d) => d.name === "iPhone");
  assert.equal((await mac.rpc("device_drop", { key: lost.key })).late.length, 0);
  await set(mac, S, "n", "x", 120); await set(mac, PS, "p", "x", 121);
  await until("le second suit", async () => (await item(t2, S, "n")).x === 120 && (await item(t2, PS, "p")).x === 121);
  await sleep(500); assert.equal((await item(tel, S, "n")).x, 90); assert.equal((await item(tel, PS, "p")).x, 33);
  await assert.rejects((async () => { const t3 = await instance(7765); await t3.rpc("pair", { link, name: "vieux code" }); await until("rien", async () => (await txt(t3, S, "n")) === "privé", 2500); })(), /délai/);

  // Rendu à tous les appareils.
  await mac.rpc("keep_here", { b: X, on: false }); await until("rendu", async () => (await txt(t2, XS, "x")) === "jamais");
  console.log("mes appareils : tout est bon");
} catch (e) { console.error(e); process.exitCode = 1; } finally { cleanup(); }
