// Gros fichiers : ils arrivent dès la fin de l'envoi, reprennent après une coupure et ne se bloquent pas entre eux.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { randomBytes } from "node:crypto";
import { relay, instance, until, cleanup, sleep } from "./lib.mjs";

const put = (x, board, id, v) => x.rpc("apply", { groups: [{ b: board, ops: [{ o: "new", id, v }] }] });
const step = (t) => console.log("  ok  " + t);

/** Connexion lente entre une application et le relais. `last` : heure du dernier morceau passé. */
function slow(target, port) {
  const link = { rate: Infinity, refuse: () => false, last: 0, parts: [], url: `http://127.0.0.1:${port}` };
  let free = 0;
  const server = http.createServer(async (req, res) => {
    const part = req.url.match(/\/f\/([\w-]+)\/(\d+)/), chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    if (part && req.method === "PUT") {
      if (link.refuse(part[1], +part[2])) return req.socket.destroy();
      // Le débit est partagé par tous les envois en cours, comme sur une vraie connexion.
      free = Math.max(free, Date.now()) + (body.length / link.rate) * 1000;
      await sleep(free - Date.now());
      link.last = Date.now();
      link.parts.push(part[1] + "/" + part[2]);
    }
    const up = http.request(target + req.url, { method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on("error", () => res.destroy());
    up.end(body);
  });
  server.on("upgrade", (req, socket, head) => {
    const up = net.connect(new URL(target).port, "127.0.0.1", () => {
      up.write(`GET ${req.url} HTTP/1.1\r\n${req.rawHeaders.map((v, i) => (i % 2 ? v + "\r\n" : v + ": ")).join("")}\r\n`);
      up.write(head); up.pipe(socket); socket.pipe(up);
    });
    for (const s of [up, socket]) s.on("error", () => { up.destroy(); socket.destroy(); });
  });
  server.listen(port);
  link.stop = () => { server.close(); server.closeAllConnections(); };
  return link;
}

let link;
try {
  const [r, a, b] = await Promise.all([relay(8795), instance(7731), instance(7732)]);
  link = slow(r, 8796);
  await a.rpc("relay", { url: link.url, key: "cle-test" });
  const T = await a.rpc("new_board", { title: "Images" });
  await put(a, T, "n", { type: "note", x: 0, y: 0, text: "x" });
  const sh = await a.rpc("share", { b: T });
  await b.rpc("join", { link: sh.editor });
  await until("projet reçu", async () => (await b.rpc("items", { b: T, ids: ["n"] })).n);
  // Changer de nom quand un projet est déjà partagé ne fige pas l'application.
  await Promise.race([b.rpc("me", { name: "Bo", color: "#0a0" }), sleep(5000).then(() => { throw new Error("application figée"); })]);
  step("changer de nom avec un projet partagé");
  const add = async (id, size) => {
    const f = (await (await fetch(`${a.url}/bytes/add_file?name=${id}.bin`, { method: "POST", body: randomBytes(size) })).json()).ok;
    await put(a, T, id, { type: "file", x: 1, y: 1, ...f });
    return f.file;
  };
  const got = (hash) => async () => (await fetch(`${b.url}/file/${hash}`)).ok;
  /** Temps entre la fin de l'envoi et l'arrivée chez l'autre. */
  const arrives = async (what, hash, ms) => { const t = Date.now(); await until(what, got(hash), ms); return Date.now() - t; };
  const limit = +(process.env.LIMITE ?? 1);

  // Dix secondes d'envoi : l'autre Mac l'a sitôt l'envoi fini.
  link.rate = 1_500_000;
  const t = Date.now();
  const big = await add("gros", 15_000_000);
  await arrives("gros fichier", big, 90000 * limit);
  console.log(`      15 Mo à 1,5 Mo/s : ${((Date.now() - t) / 1000).toFixed(1)} s (minimum 10)`);
  console.log(`      dont ${((Date.now() - link.last) / 1000).toFixed(1)} s après la fin de l'envoi`);
  if (limit === 1) assert.ok(Date.now() - link.last < 5000, "trop d'attente après l'envoi");
  step("un gros fichier arrive dès la fin de l'envoi");

  // Un fichier qui ne passe pas ne retarde pas les suivants.
  link.rate = Infinity;
  let bad = null;
  link.refuse = (id) => id === (bad ??= id);
  await add("bloque", 3_000_000);
  await until("envoi refusé", () => bad);
  await sleep(8000);
  link.rate = 1_500_000;
  const next = await add("suivant", 3_000_000);
  const wait = await arrives("fichier suivant", next, 90000 * limit);
  console.log(`      3 Mo après un fichier bloqué : ${(wait / 1000).toFixed(1)} s (minimum 2)`);
  if (limit === 1) assert.ok(wait < 5000, "retardé par un autre fichier");
  step("un fichier bloqué ne retarde pas les autres");

  // Coupure au milieu : seuls les morceaux manquants repartent.
  link.refuse = (id, part) => part >= 5;
  link.rate = Infinity; link.parts = [];
  const cut = await add("coupe", 9_000_000);
  await until("premiers morceaux", () => link.parts.length >= 5);
  await sleep(1500);
  link.refuse = () => false;
  await arrives("reprise", cut, 90000 * limit);
  const twice = link.parts.length - new Set(link.parts).size;
  console.log(`      morceaux envoyés deux fois : ${twice}`);
  if (limit === 1) assert.equal(twice, 0);
  step("un envoi coupé reprend où il en était");
  console.log("fichiers : tout est bon");
} catch (e) { console.error(e); process.exitCode = 1; } finally { link?.stop(); cleanup(); }
