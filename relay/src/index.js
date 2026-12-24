// Relais CreaNote : une « salle » par projet partagé.
// Il stocke et redistribue des messages chiffrés qu'il ne sait pas lire. Il ne connaît ni les
// noms des tableaux, ni leur contenu, ni la clé du projet.
import { DurableObject } from "cloudflare:workers";

const UPDATE = 1, PRESENCE = 2, COMPACT = 3, ACK = 4, READY = 5, CARD = 6, FILE = 7;
/** Ajoutés à la fin de READY : la version, qui annonce les cartes de membre et le retrait, puis le premier numéro de la salle. */
const VERSION = 3;
const MAX_CARD = 2048, MAX_CARDS = 200;
const MAX_MESSAGE = 1_100_000;
/** Code de fermeture : la salle a atteint sa limite de place. */
const FULL = 4013;

const digest = async (text) => {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
// Un navigateur ne peut pas mettre d'en-tête sur une WebSocket : son jeton suit le protocole « creanote ».
const PROTOCOL = "creanote";
const bearer = (req) => (req.headers.get("authorization") ?? "").replace(/^Bearer /, "") || (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim()).find((p) => p && p !== PROTOCOL) || "";
const text = (body, status) => new Response(body, { status });

const MB = 1 << 20, DAY = 86_400_000;
/** Limites du serveur ouvert à tous, réglées dans wrangler.jsonc. Une salle créée avec la clé n'en a pas. */
const limits = (env) => ({ room: +(env.ROOM_MB ?? 200) * MB, total: +(env.TOTAL_MB ?? 4000) * MB, perDay: +(env.NEW_PER_DAY ?? 20), sleep: +(env.SLEEP_DAYS ?? 180) * DAY });
/** Un foyer reçoit tout un bloc d'adresses IPv6 : on ne compte que le bloc. */
const network = (ip) => {
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("::"), a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  return (tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b]).slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":");
};

// Le site, l'installeur, le téléphone et les pages web sont des fichiers de public/, servis avant ce code.
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/r\/([\w-]{20,40})(\/f\/[\w-]{20,40}\/\d{1,5}|\/cards|\/move|\/moved)?$/);
    if (!m) return text("introuvable", 404);
    const room = env.ROOMS.get(env.ROOMS.idFromName(m[1]));
    if (req.method !== "POST") return room.fetch(req);
    if (m[2] && m[2] !== "/move") return text("introuvable", 404);
    const token = bearer(req);
    // La clé de création est facultative : elle lève les limites, et permet de fermer n'importe quelle salle.
    const admin = !!env.CREATE_KEY && !!token && (await digest(token)) === (await digest(env.CREATE_KEY));
    const body = await req.json().catch(() => null);
    if (!body) return text("invalide", 400);
    if (m[2]) return text(...(await room.move(body, admin ? null : token)));
    if (!admin) {
      if (token || env.OPEN !== "1") return text("refusé", 401);
      const no = await env.GATE.get(env.GATE.idFromName("gate")).admit(network(req.headers.get("cf-connecting-ip") ?? ""));
      if (no) return text(...no);
    }
    return text(...(await room.create(body, m[1], !admin)));
  },
};

/** Compte la place prise par les salles ouvertes sans clé, et les nouvelles salles du jour. */
export class Gate extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, bytes INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS total(id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS today(who TEXT PRIMARY KEY, n INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS salt(day INTEGER NOT NULL, value TEXT NOT NULL);`);
  }
  full() {
    return (this.sql.exec("SELECT bytes FROM total").toArray()[0]?.bytes ?? 0) >= limits(this.env).total;
  }
  /** `null` si une nouvelle salle est permise. L'adresse IP n'est gardée que brouillée, et jusqu'au lendemain. */
  async admit(ip) {
    if (this.full()) return ["plein", 507];
    const day = Math.floor(Date.now() / DAY);
    if (this.sql.exec("SELECT day FROM salt").toArray()[0]?.day !== day) {
      this.sql.exec("DELETE FROM salt; DELETE FROM today;");
      this.sql.exec("INSERT INTO salt VALUES(?,?)", day, crypto.randomUUID());
    }
    const who = await digest(this.sql.exec("SELECT value FROM salt").one().value + ip);
    const { n } = this.sql.exec("INSERT INTO today VALUES(?,1) ON CONFLICT(who) DO UPDATE SET n=n+1 RETURNING n", who).one();
    return n > limits(this.env).perDay ? ["limite du jour", 429] : null;
  }
  /** Taille d'une salle, 0 si elle n'existe plus. Répond `true` quand le serveur est plein. */
  report(id, bytes) {
    const old = this.sql.exec("SELECT bytes FROM rooms WHERE id=?", id).toArray()[0]?.bytes ?? 0;
    if (bytes) this.sql.exec("INSERT OR REPLACE INTO rooms VALUES(?,?)", id, bytes);
    else this.sql.exec("DELETE FROM rooms WHERE id=?", id);
    this.sql.exec("INSERT INTO total VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET bytes=max(0,bytes+?2)", bytes, bytes - old);
    return this.full();
  }
}

const withSeq = (kind, seq, data) => {
  const out = new Uint8Array(9 + (data?.byteLength ?? 0));
  out[0] = kind;
  new DataView(out.buffer).setBigUint64(1, BigInt(seq));
  if (data) out.set(new Uint8Array(data), 9);
  return out;
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Répond aux battements de cœur sans réveiller la salle.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  tables() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS auth(role TEXT PRIMARY KEY, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS log(seq INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS files(id TEXT, part INTEGER, parts INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(id, part));
      CREATE TABLE IF NOT EXISTS cards(slot TEXT PRIMARY KEY, data BLOB NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS moved(box TEXT NOT NULL);`);
  }
  /** Présent si la salle a été ouverte sans clé : premier numéro, dernière visite, taille annoncée. */
  open() {
    const has = this.sql.exec("SELECT 1 FROM sqlite_master WHERE name='open'").toArray().length;
    return has ? this.sql.exec("SELECT * FROM open").one() : null;
  }
  async create({ read, write, owner }, id, open) {
    if (![read, write].every((t) => typeof t === "string" && t.length < 200)) return ["invalide", 400];
    // Sans propriétaire, personne ne pourrait refermer la salle.
    if (owner === undefined ? open : typeof owner !== "string" || owner.length < 20 || owner.length > 200) return ["invalide", 400];
    const hashes = await Promise.all([read, write, owner ?? ""].map(digest));
    if (this.exists()) return ["existe déjà", 409];
    this.tables();
    this.sql.exec("INSERT INTO auth VALUES('read',?),('write',?)", hashes[0], hashes[1]);
    if (owner) this.sql.exec("INSERT INTO auth VALUES('owner',?)", hashes[2]);
    if (open) {
      const now = Date.now();
      this.sql.exec("CREATE TABLE open(id TEXT NOT NULL, born INTEGER NOT NULL, seen INTEGER NOT NULL, told INTEGER NOT NULL)");
      this.sql.exec("INSERT INTO open VALUES(?1,?2,?2,0)", id, now);
      // Une salle effacée puis rouverte reprend plus haut : un membre qui a gardé l'ancien numéro ne manque rien.
      this.sql.exec("INSERT INTO log VALUES(?,x'')", now);
      this.sql.exec("DELETE FROM log");
      await this.ctx.storage.setAlarm(now + limits(this.env).sleep);
      await this.tell(true);
    }
    return ["ok", 200];
  }
  gate() {
    return this.env.GATE.get(this.env.GATE.idFromName("gate"));
  }
  /** Annonce la taille quand elle a assez changé. `true` : le serveur est plein. */
  async tell(force) {
    const o = this.open();
    if (!o) return false;
    const size = this.sql.databaseSize, step = Math.max(256 << 10, Math.min(5 * MB, o.told / 10));
    if (!force && !this.full && Math.abs(size - o.told) < step) return false;
    this.sql.exec("UPDATE open SET told=?", size);
    return (this.full = await this.gate().report(o.id, size));
  }
  /** Personne n'est venu depuis longtemps : la salle s'efface. Les copies des membres restent chez eux. */
  async alarm() {
    const o = this.open(), { sleep } = limits(this.env);
    if (!o) return;
    const end = (this.ctx.getWebSockets().length ? Date.now() : o.seen) + sleep;
    if (end > Date.now()) return this.ctx.storage.setAlarm(end);
    await this.gate().report(o.id, 0);
    await this.ctx.storage.deleteAll();
  }
  exists() {
    return this.sql.exec("SELECT name FROM sqlite_master WHERE name='auth'").toArray().length > 0;
  }

  /** `null`, ou les nouvelles clés, chacune chiffrée pour une seule des personnes qui restent. */
  moved() {
    const rows = this.sql.exec("SELECT box FROM moved").toArray();
    return rows.length ? rows.map((r) => r.box).filter(Boolean) : null;
  }

  /**
   * Ferme la salle pour de bon : le projet continue ailleurs, sous une autre clé.
   * `since` prouve que le demandeur a tout reçu ; sinon une modification récente serait perdue.
   */
  async move({ since, boxes }, token) {
    if (!this.exists()) return ["salle inconnue", 404];
    this.tables();
    const hash = token === null ? null : await digest(token);
    // `null` : clé de création. Sinon, il faut être la personne qui a ouvert la salle.
    if (hash !== null && !this.sql.exec("SELECT 1 FROM auth WHERE role='owner' AND hash=?", hash).toArray().length) return ["refusé", 401];
    if (!Number.isInteger(since) || !Array.isArray(boxes) || boxes.length > MAX_CARDS + 1 || !boxes.every((b) => typeof b === "string" && b.length < 4096)) return ["invalide", 400];
    if (this.moved()) return ["déjà fermée", 409];
    if (this.sql.exec("SELECT coalesce(max(seq),0) n FROM log").one().n > since) return ["en retard", 412];
    this.sql.exec("INSERT INTO moved VALUES('')");
    for (const b of boxes) this.sql.exec("INSERT INTO moved VALUES(?)", b);
    this.sql.exec("DELETE FROM log; DELETE FROM files; DELETE FROM cards;");
    for (const ws of this.ctx.getWebSockets()) try { ws.close(4001, "clé changée"); } catch {}
    await this.tell(true);
    return ["ok", 200];
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (!this.exists()) return text("salle inconnue", 404);
    const hash = await digest(bearer(req));
    const role = this.sql.exec("SELECT role FROM auth WHERE hash=? AND role!='owner'", hash).toArray()[0]?.role;
    if (!role) return text("refusé", 401);
    this.tables();
    const boxes = this.moved();
    if (url.pathname.endsWith("/moved")) return boxes ? Response.json(boxes) : text("ouverte", 404);
    if (boxes) return text("clé changée", 401);
    if (url.pathname.endsWith("/cards")) {
      const rows = this.sql.exec("SELECT data FROM cards ORDER BY at, rowid").toArray();
      return Response.json(rows.map((r) => btoa(String.fromCharCode(...new Uint8Array(r.data)))));
    }

    const file = url.pathname.match(/\/f\/([\w-]+)\/(\d+)$/);
    if (file) return this.file(req, url, role, file[1], +file[2]);

    if (req.headers.get("upgrade") !== "websocket") return text("WebSocket attendu", 426);
    const o = this.open();
    if (o && Date.now() - o.seen > DAY) this.sql.exec("UPDATE open SET seen=?", Date.now());
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [role]);
    const since = Number(url.searchParams.get("since")) || 0;
    for (const { seq, data } of this.sql.exec("SELECT seq,data FROM log WHERE seq>? ORDER BY seq", since)) {
      server.send(withSeq(UPDATE, seq, data));
    }
    server.send(withSeq(READY, this.sql.exec("SELECT count(*) n FROM log").one().n, withSeq(VERSION, o?.born ?? 0)));
    const asked = req.headers.get("sec-websocket-protocol");
    return new Response(null, { status: 101, webSocket: client, headers: asked ? { "sec-websocket-protocol": PROTOCOL } : {} });
  }

  async file(req, url, role, id, part) {
    if (req.method === "HEAD") {
      return new Response(null, { status: this.sql.exec("SELECT 1 FROM files WHERE id=? AND part=?", id, part).toArray().length ? 200 : 404 });
    }
    if (req.method === "GET") {
      const row = this.sql.exec("SELECT parts,data FROM files WHERE id=? AND part=?", id, part).toArray()[0];
      return row ? new Response(row.data, { headers: { "x-parts": String(row.parts) } }) : text("absent", 404);
    }
    if (req.method !== "PUT" || role !== "write") return text("refusé", 403);
    const data = await req.arrayBuffer();
    if (data.byteLength > MAX_MESSAGE) return text("trop gros", 413);
    if (this.open() && (this.sql.databaseSize + data.byteLength > limits(this.env).room || (this.full && (await this.tell())))) return text("plein", 413);
    if (this.moved()) return text("clé changée", 401);
    const parts = Number(url.searchParams.get("n")) || 1;
    this.sql.exec("INSERT OR REPLACE INTO files VALUES(?,?,?,?)", id, part, parts, data);
    // Prévient les autres de l'avancement. Le dernier morceau part toujours après les autres : avec lui, le fichier est complet.
    const name = new TextEncoder().encode(id), msg = new Uint8Array(5 + name.length), v = new DataView(msg.buffer);
    msg[0] = FILE;
    v.setUint16(1, part + 1);
    v.setUint16(3, parts);
    msg.set(name, 5);
    this.others(null, msg);
    await this.tell();
    return text("ok", 200);
  }

  others(ws, msg) {
    for (const o of this.ctx.getWebSockets()) {
      if (o !== ws) try { o.send(msg); } catch {}
    }
  }

  async webSocketMessage(ws, msg) {
    if (typeof msg === "string" || msg.byteLength > MAX_MESSAGE || !msg.byteLength) return;
    const kind = new Uint8Array(msg, 0, 1)[0];
    if (kind === CARD) return this.card(msg);
    // Un message déjà en route quand la salle a fermé.
    if (this.moved()) return;
    if (kind === PRESENCE) return this.others(ws, msg);
    if (!this.ctx.getTags(ws).includes("write")) return ws.close(1008, "lecture seule");
    if (kind === UPDATE) {
      // Un peu de marge sur les fichiers : le texte d'un projet plein doit encore passer.
      if (this.open() && this.sql.databaseSize > limits(this.env).room * 1.25) return ws.close(FULL, "plein");
      const data = msg.slice(1);
      const { seq } = this.sql.exec("INSERT INTO log(data) VALUES(?) RETURNING seq", data).one();
      ws.send(withSeq(ACK, seq));
      this.others(ws, withSeq(UPDATE, seq, data));
      await this.tell();
    } else if (kind === COMPACT && msg.byteLength >= 9) {
      this.sql.exec("DELETE FROM log WHERE seq<=?", Number(new DataView(msg).getBigUint64(1)));
    }
  }
  /** Carte de membre, illisible ici. L'emplacement est un secret de l'appareil : personne d'autre ne peut la remplacer. */
  async card(msg) {
    if (msg.byteLength <= 33 || msg.byteLength > MAX_CARD) return;
    const slot = await digest(new Uint8Array(msg, 1, 32).join());
    if (this.moved()) return;
    const known = this.sql.exec("SELECT 1 FROM cards WHERE slot=?", slot).toArray().length;
    if (!known && this.sql.exec("SELECT count(*) n FROM cards").one().n >= MAX_CARDS) return;
    this.sql.exec("INSERT INTO cards VALUES(?1,?2,?3) ON CONFLICT(slot) DO UPDATE SET data=?2", slot, msg.slice(33), Date.now());
  }
  webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch {}
  }
  webSocketError() {}
}
