import { rpc } from "./api";

export type Item = Record<string, any>;
export type Op = { b?: string; o: "new" | "set" | "del" | "meta"; id?: string; k?: string; v?: any };
type Board = {
  id: string; meta: Item; items: Map<string, Item>; infos: Record<string, Item>;
  path: { id: string; title: string }[]; project: string | null; sync: string | null; root: string | null; role: string | null; gone: boolean; claude: number; web?: boolean; members: Record<string, { name: string; color: string; out?: boolean }>;
};

export const S = {
  me: { id: "", name: "", color: "" },
  home: "",
  settings: {} as Item,
  labels: [] as { id: string; name: string; color: string }[],
  board: null as unknown as Board,
  sel: new Set<string>(),
  view: { x: 0, y: 0, z: 1 },
  presenting: false,
};

type Fn = (...a: any[]) => void;
const subs: Record<string, Fn[]> = {};
export const on = (e: string, f: Fn) => { (subs[e] ??= []).push(f); };
export const emit = (e: string, ...a: any[]) => subs[e]?.forEach((f) => f(...a));

export const uid = () => {
  const abc = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => abc[b % 62]).join("");
};
export const item = (id: string): Item | undefined => S.board.items.get(id);
/** Personnes encore dans le projet. Celles qui en ont été retirées gardent leur nom sur leurs anciennes tâches. */
export const present = () => Object.entries(S.board.members).filter(([, m]) => !m.out);
export const readOnly = () => S.board.role === "reader" || S.presenting;

// --- Écriture ---------------------------------------------------------------
// Les commandes partent une par une, dans l'ordre. L'interface applique tout de suite ses propres
// changements ; ceux des autres reçus pendant un envoi sont relus une fois la file vide.
let queue: Promise<any> = Promise.resolve();
let waiting = 0;
const stale = new Set<string>();

export function send(cmd: string, args: any = {}): Promise<any> {
  waiting++;
  const p = queue.then(() => rpc(cmd, args));
  queue = p.catch(() => {}).finally(() => { if (--waiting === 0) refresh(); });
  return p;
}
async function refresh() {
  if (!stale.size) return;
  const b = S.board.id, ids = [...stale];
  stale.clear();
  const got = await rpc("items", { b, ids });
  if (S.board.id !== b) return;
  if (waiting) { ids.forEach((i) => stale.add(i)); return; }
  merge(got);
}
function merge(items: Record<string, Item | null>) {
  for (const [id, v] of Object.entries(items)) {
    if (v) S.board.items.set(id, v); else { S.board.items.delete(id); S.sel.delete(id); }
  }
  index = null;
  emit("items", Object.keys(items), true);
}
export function remoteChange(e: any) {
  // Les noms et couleurs sont inscrits dans le tableau racine du projet, pas dans ses sous-tableaux.
  if (e.meta && S.board && (e.b === S.board.id || e.b === S.board.root)) readMembers(e.meta);
  if (e.b === loading) Object.keys(e.items).forEach((i) => missed.add(i));
  if (e.b !== S.board?.id) return;
  if (e.meta) { S.board.meta = e.meta; emit("meta"); }
  if (waiting) Object.keys(e.items).forEach((i) => stale.add(i));
  else merge(e.items);
}
function readMembers(meta: Item) {
  for (const [k, v] of Object.entries(meta)) if (k.startsWith("m:")) setMember(k.slice(2), v);
}
/** Redessine les cartes où cette personne apparaît : tâche assignée, commentaire, réaction. */
function setMember(id: string, m: { name: string; color: string; out?: boolean }) {
  const old = S.board.members[id];
  S.board.members[id] = m;
  if (old?.name === m.name && old.color === m.color) return;
  const hit = [...S.board.items].filter(([, v]) => v.who === id || v.by === id || Object.keys(v).some((k) => k.startsWith("e:") && k.endsWith(":" + id))).map(([i]) => i);
  if (hit.length) emit("items", hit, true);
}
/** Mon nom ou ma couleur : visible tout de suite, enregistré dans l'ordre des clics. */
export function saveMe(kv: { name?: string; color?: string }) {
  S.me = { ...S.me, ...kv };
  const { name, color } = S.me;
  setMember(S.me.id, { name, color });
  emit("me");
  return send("me", { name, color });
}

export function edit(ops: Op[]) {
  if (!ops.length) return;
  if (readOnly()) { emit("toast", "Ce tableau est en lecture seule."); return; }
  const touched = new Set<string>();
  const groups: { b: string; ops: Op[] }[] = [];
  for (const op of ops) {
    const b = op.b ?? S.board.id;
    let g = groups.find((g) => g.b === b);
    if (!g) groups.push((g = { b, ops: [] }));
    g.ops.push(op);
    if (b !== S.board.id) continue;
    if (op.o === "meta") { if (op.v == null) delete S.board.meta[op.k!]; else S.board.meta[op.k!] = op.v; emit("meta"); continue; }
    touched.add(op.id!);
    if (op.o === "new") {
      const v = { ...op.v };
      for (const k of ["text", "cap"]) if (typeof v[k] === "string") v[k] = { r: 0, d: [[v[k] + "\n", {}]] };
      S.board.items.set(op.id!, v);
      if (op.v.text !== undefined || op.v.cap !== undefined) stale.add(op.id!);
    } else if (op.o === "del") { S.board.items.delete(op.id!); S.sel.delete(op.id!); }
    else {
      const it = item(op.id!);
      if (it) S.board.items.set(op.id!, withKey(it, op.k!, op.v));
    }
  }
  index = null;
  if (touched.size) emit("items", [...touched], false);
  const b = S.board.id;
  return send("apply", { groups }).catch((e) => {
    // Rien n'a été enregistré : l'écran doit revenir à ce qui l'est vraiment.
    if (S.board.id === b) touched.forEach((i) => stale.add(i));
    emit("toast", e.message);
  });
}
function withKey(it: Item, k: string, v: any) {
  const n = { ...it };
  if (v == null) delete n[k]; else n[k] = v;
  return n;
}
export const set = (id: string, kv: Item): Op[] => Object.entries(kv).map(([k, v]) => ({ o: "set", id, k, v: v ?? null }));

// --- Lecture ----------------------------------------------------------------
let index: Map<string, string[]> | null = null;
/** Cartes rangées dans `parent` (colonne, liste, « unsorted » ou "" pour le tableau), triées. */
export function kids(parent: string): string[] {
  if (!index) {
    index = new Map();
    for (const [id, v] of S.board.items) {
      if (v.del) continue;
      const p = v.on ? "on:" + v.on : v.in ?? "";
      let l = index.get(p);
      if (!l) index.set(p, (l = []));
      l.push(id);
    }
    const o = (i: string) => S.board.items.get(i)!.o ?? 0;
    for (const l of index.values()) l.sort((a, b) => o(a) - o(b) || (a < b ? -1 : 1));
  }
  return index.get(parent) ?? [];
}
export const orderAt = (parent: string, at: number, skip: Set<string> = new Set()) => {
  const l = kids(parent).filter((i) => !skip.has(i));
  const a = l[at - 1] ? item(l[at - 1])!.o ?? 0 : null, b = l[at] ? item(l[at])!.o ?? 0 : null;
  return a === null ? (b === null ? 1 : b - 1) : b === null ? a + 1 : (a + b) / 2;
};
export const plain = (t: any): string => (t?.d ?? []).map((r: any) => r[0]).join("").replace(/\u2028/g, "\n").replace(/\n$/, "");
export const topZ = () => Math.max(0, ...kids("").map((i) => item(i)!.z ?? 0)) + 1;

let turn = 0, loading = "";
/** Changements des autres arrivés pendant l'ouverture, peut-être absents de la réponse. */
const missed = new Set<string>();
/** Répond `false` si un autre tableau a été demandé entre-temps. */
export async function load(id: string) {
  const mine = ++turn;
  await queue;
  if (mine !== turn) return false;
  loading = id; missed.clear();
  const b = await rpc("open", { id });
  if (mine !== turn) return false;
  loading = "";
  stale.clear();
  S.board = { ...b, items: new Map(Object.entries(b.items)) };
  S.sel.clear();
  index = null;
  if (missed.size) { missed.forEach((i) => stale.add(i)); if (!waiting) refresh(); }
  return true;
}
/** Attend que tout ce qui a été demandé soit enregistré. */
export async function saved() { while (waiting) await queue; }
export const saveSettings = (kv: Item) => { Object.assign(S.settings, kv); send("settings", { ...S.settings }).catch((e) => emit("toast", e.message)); emit("settings"); };
