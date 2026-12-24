// Tableur : saisie dans les cellules, types, mise en forme et formules calculées par le cœur.
import { S, Item, item, edit, set, uid, emit, readOnly, Op } from "./state";
import { h, menu, track, clamp } from "./dom";
import { rpc } from "./api";

type Sel = { id: string; r: number; c: number; r2: number; c2: number };
export let cell: Sel | null = null;
let editing: HTMLInputElement | null = null;
/** Cellule en cours de saisie : sa place peut changer si quelqu'un ajoute une ligne au-dessus. */
let target = "";
export const typingIn = (el: HTMLElement) => !!editing && el.contains(editing);
export const reset = () => { cell = editing = null; };
/** La carte ou ses dernières lignes ont pu être supprimées par quelqu'un d'autre. */
function here(): boolean {
  const v = cell && item(cell.id);
  if (!cell || !v || v.del) { reset(); return false; }
  const R = axis(v, "r:").length - 1, C = axis(v, "k:").length - 1;
  if (Math.max(cell.r, cell.r2) > R || Math.max(cell.c, cell.c2) > C) cell = { id: cell.id, r: Math.min(cell.r, R), r2: Math.min(cell.r2, R), c: Math.min(cell.c, C), c2: Math.min(cell.c2, C) };
  return true;
}

export const axis = (v: Item, p: "r:" | "k:") => Object.entries(v).filter(([k]) => k.startsWith(p)).sort((a, b) => a[1].o - b[1].o || (a[0] < b[0] ? -1 : 1)).map(([k, x]) => ({ id: k.slice(2), ...x }));
export function newTable(rows = 4, cols = 3): Item {
  const v: Item = { type: "table" };
  for (let i = 0; i < rows; i++) v["r:" + uid().slice(0, 6)] = { o: i };
  for (let i = 0; i < cols; i++) v["k:" + uid().slice(0, 6)] = { o: i, w: 120 };
  return v;
}
const letter = (i: number): string => (i > 25 ? letter(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));
const parse = (t: string) => { const x = t.replace(/[\s\u202f€%]/g, "").replace(",", "."); return x !== "" && isFinite(+x) ? +x : null; };

export function format(raw: string, t?: string) {
  if (raw === "" || t === "text") return raw;
  const n = parse(raw);
  if (t === "check") return raw;
  if (t === "date" || (!t && /^\d{4}-\d\d-\d\d$/.test(raw))) { const d = new Date(raw); return isNaN(+d) ? raw : d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }); }
  if (n === null) return raw;
  if (t === "num") return n.toLocaleString("fr-FR", { maximumFractionDigits: 6 });
  if (t === "cur") return n.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
  if (t === "pct") return (/%/.test(raw) ? n / 100 : n).toLocaleString("fr-FR", { style: "percent", maximumFractionDigits: 2 });
  return raw;
}
/** « 12/03/2026 » devient une vraie date. */
const normal = (t: string) => { const m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(t.trim()); return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : t; };

export function buildTable(id: string, v: Item) {
  const rows = axis(v, "r:"), cols = axis(v, "k:"), ro = readOnly();
  const active = cell?.id === id ? cell : null;
  const raw = rows.map((r) => cols.map((c) => v[`c:${r.id}:${c.id}`]?.v ?? ""));
  const table = h("table.sheet-t", { "data-table": id }, h("colgroup", null, h("col", { style: { width: "26px" } }), cols.map((c) => h("col", { style: { width: (c.w ?? 120) + "px" } }))),
    h("thead", null, h("tr", null, h("th"), cols.map((c, i) => h("th.ctl", { "data-col": i, oncontextmenu: (e: MouseEvent) => axisMenu(e, id, "k:", i) }, letter(i), ro ? null : h("i.grip", { onpointerdown: (e: PointerEvent) => widen(e, id, c) }))))),
    h("tbody", null, rows.map((r, ri) => h("tr", null, h("th.ctl", { "data-row": ri, oncontextmenu: (e: MouseEvent) => axisMenu(e, id, "r:", ri) }, String(ri + 1)), cols.map((c, ci) => {
      const x = v[`c:${r.id}:${c.id}`] ?? {}, s = raw[ri][ci];
      const inSel = active && ri >= Math.min(active.r, active.r2) && ri <= Math.max(active.r, active.r2) && ci >= Math.min(active.c, active.c2) && ci <= Math.max(active.c, active.c2);
      const td = h("td.ctl" + (inSel ? ".in" : "") + (active?.r === ri && active.c === ci ? ".at" : "") + (parse(s) !== null || s.startsWith("=") ? ".n" : ""), { "data-r": ri, "data-c": ci, "data-color": x.bg, style: { "font-weight": x.b ? "650" : null, "font-style": x.i ? "italic" : null, "text-align": x.al } });
      if (x.t === "check") td.append(h("input", { type: "checkbox", checked: s === "1", disabled: ro, onchange: () => edit(set(id, { [`c:${r.id}:${c.id}`]: { ...x, v: s === "1" ? "" : "1" } })) }));
      else td.textContent = s.startsWith("=") ? "…" : format(s, x.t);
      return td;
    })))));
  if (raw.some((r) => r.some((x) => x.startsWith("=")))) rpc("calc", { rows: raw }).then((out: string[][]) => {
    out.forEach((r, ri) => r.forEach((x, ci) => {
      if (!raw[ri][ci].startsWith("=")) return;
      const td = table.querySelector(`td[data-r="${ri}"][data-c="${ci}"]`);
      if (td && !td.querySelector("input")) { td.textContent = x.startsWith("#") ? x : format(x, v[`c:${rows[ri].id}:${cols[ci].id}`]?.t); td.classList.toggle("err", x.startsWith("#")); if (x.startsWith("#")) (td as HTMLElement).title = ERRORS[x] ?? "Formule incorrecte"; }
    }));
  }).catch(() => {});
  return h("div.tscroll", { class: active ? "live" : "" }, table);
}
const ERRORS: Record<string, string> = { "#DIV/0!": "Division par zéro", "#NOM?": "Fonction ou nom inconnu", "#VALEUR!": "Type de valeur inattendu", "#REF!": "Cellule inexistante", "#CIRC!": "La formule dépend d'elle-même", "#N/A": "Valeur introuvable" };

function widen(e: PointerEvent, id: string, c: any) {
  e.stopPropagation(); e.preventDefault();
  const col = document.querySelectorAll<HTMLElement>(`[data-table="${id}"] col`)[axis(item(id)!, "k:").findIndex((x) => x.id === c.id) + 1];
  let w = c.w ?? 120;
  track(e, (m) => { w = clamp((c.w ?? 120) + (m.clientX - e.clientX) / S.view.z, 40, 700); col.style.width = w + "px"; }, (_, no) => { if (!no) edit(set(id, { ["k:" + c.id]: { o: c.o, w: Math.round(w) } })); });
}
export function insert(id: string, p: "r:" | "k:", at: number) {
  const l = axis(item(id)!, p), a = l[at - 1]?.o ?? (l[0]?.o ?? 0) - 2, b = l[at]?.o ?? a + 2;
  return edit(set(id, { [p + uid().slice(0, 6)]: p === "k:" ? { o: (a + b) / 2, w: 120 } : { o: (a + b) / 2 } }));
}
function removeAxis(id: string, p: "r:" | "k:", at: number) {
  const v = item(id)!, l = axis(v, p);
  if (l.length < 2) return emit("toast", "Il faut garder au moins une ligne et une colonne.");
  const x = l[at].id, ops: Op[] = [{ o: "set", id, k: p + x, v: null }];
  for (const k of Object.keys(v)) if (k.startsWith("c:") && k.split(":")[p === "r:" ? 1 : 2] === x) ops.push({ o: "set", id, k, v: null });
  cell = null; edit(ops);
}
function moveAxis(id: string, p: "r:" | "k:", at: number, by: number) {
  const l = axis(item(id)!, p), a = l[at], b = l[at + by];
  const strip = ({ id: _, ...x }: any) => x;
  if (b) edit(set(id, { [p + a.id]: { ...strip(a), o: b.o }, [p + b.id]: { ...strip(b), o: a.o } }));
}
function axisMenu(e: MouseEvent, id: string, p: "r:" | "k:", at: number) {
  if (readOnly()) return;
  e.preventDefault(); e.stopPropagation();
  const r = p === "r:";
  menu({ x: e.clientX, y: e.clientY }, [
    { label: r ? "Insérer une ligne au-dessus" : "Insérer une colonne à gauche", run: () => insert(id, p, at) }, { label: r ? "Insérer une ligne en dessous" : "Insérer une colonne à droite", run: () => insert(id, p, at + 1) }, "-",
    { label: r ? "Monter" : "Déplacer à gauche", run: () => moveAxis(id, p, at, -1) }, { label: r ? "Descendre" : "Déplacer à droite", run: () => moveAxis(id, p, at, 1) }, "-",
    { label: r ? "Supprimer la ligne" : "Supprimer la colonne", danger: true, run: () => removeAxis(id, p, at) }]);
}

const keyOf = (v: Item, r: number, c: number) => `c:${axis(v, "r:")[r]?.id}:${axis(v, "k:")[c]?.id}`;
export function eachCell(f: (x: Item, r: number, c: number) => Item | null) {
  if (!here() || !cell) return;
  const v = item(cell.id)!, kv: Item = {};
  for (let r = Math.min(cell.r, cell.r2); r <= Math.max(cell.r, cell.r2); r++) for (let c = Math.min(cell.c, cell.c2); c <= Math.max(cell.c, cell.c2); c++) { const k = keyOf(v, r, c), n = f(v[k] ?? {}, r, c); kv[k] = n && Object.keys(n).length ? n : null; }
  edit(set(cell.id, kv));
}
export function select(s: Sel | null) {
  const old = cell?.id; cell = s;
  emit("items", [...new Set([old, s?.id].filter((x) => x && item(x)))], false);
  emit("select");
}
/** Un simple clic sur une cellule d'un tableur qui n'était pas encore actif. */
export function choose(td: HTMLElement) {
  const id = td.closest<HTMLElement>("[data-table]")?.dataset.table, r = +td.dataset.r!, c = +td.dataset.c!;
  if (!id || !item(id)) return;
  commit(); select({ id, r, c, r2: r, c2: c });
}
export function pointer(e: PointerEvent): boolean {
  const td = (e.target as HTMLElement).closest<HTMLElement>("td[data-r]"), id = td?.closest<HTMLElement>("[data-table]")?.dataset.table;
  if (!td || !id || (e.target as HTMLElement).tagName === "INPUT") return false;
  const r = +td.dataset.r!, c = +td.dataset.c!;
  if (editing && editing.value.startsWith("=") && cell?.id === id && !(cell.r === r && cell.c === c)) {
    // Pendant la saisie d'une formule, un clic sur une cellule insère sa référence.
    e.preventDefault(); const ref = letter(c) + (r + 1), i = editing, p = i.selectionStart!; i.setRangeText(ref, p, i.selectionEnd!, "end"); return true;
  }
  commit();
  select(e.shiftKey && cell?.id === id ? { ...cell, r2: r, c2: c } : { id, r, c, r2: r, c2: c });
  track(e, (m) => { const t = (document.elementFromPoint(m.clientX, m.clientY) as HTMLElement)?.closest<HTMLElement>("td[data-r]"); if (t && cell && t.closest<HTMLElement>("[data-table]")?.dataset.table === id && (+t.dataset.r! !== cell.r2 || +t.dataset.c! !== cell.c2)) select({ ...cell, r2: +t.dataset.r!, c2: +t.dataset.c! }); }, () => {});
  return true;
}
export function commit(move?: [number, number]) {
  if (!editing || !here() || !cell) return;
  const i = editing; editing = null;
  const v = item(cell.id)!, k = target, [, row, col] = k.split(":");
  if (!v["r:" + row] || !v["k:" + col]) return emit("items", [cell.id], false);
  const x = v[k] ?? {}, val = normal(i.value);
  if ((x.v ?? "") !== val) edit(set(cell.id, { [k]: val || x.t || x.bg ? { ...x, v: val } : null }));
  else emit("items", [cell.id], false);
  if (move) go(move[0], move[1]);
}
export function edit_(start?: string) {
  if (readOnly() || !here() || !cell) return;
  const td = document.querySelector<HTMLElement>(`[data-table="${cell.id}"] td[data-r="${cell.r}"][data-c="${cell.c}"]`), v = item(cell.id)!, x = v[keyOf(v, cell.r, cell.c)] ?? {};
  if (!td || x.t === "check") return;
  target = keyOf(v, cell.r, cell.c);
  const i = (editing = h<HTMLInputElement>("input.cellin.ctl", { value: start ?? x.v ?? "" }));
  i.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") commit([e.shiftKey ? -1 : 1, 0]); else if (e.key === "Tab") { e.preventDefault(); commit([0, e.shiftKey ? -1 : 1]); }
    else if (e.key === "Escape") { editing = null; emit("items", [cell!.id], false); }
  });
  i.addEventListener("blur", () => setTimeout(() => { if (editing === i && document.activeElement !== i) commit(); }));
  td.replaceChildren(i); i.focus();
  i.setSelectionRange(i.value.length, i.value.length);
}
function go(dr: number, dc: number, extend = false, end = false) {
  if (!cell) return;
  const v = item(cell.id)!, R = axis(v, "r:").length - 1, C = axis(v, "k:").length - 1, r = extend ? cell.r2 : cell.r, c = extend ? cell.c2 : cell.c;
  const nr = end && dr ? (dr > 0 ? R : 0) : clamp(r + dr, 0, R), nc = end && dc ? (dc > 0 ? C : 0) : clamp(c + dc, 0, C);
  select(extend ? { ...cell, r2: nr, c2: nc } : { id: cell.id, r: nr, c: nc, r2: nr, c2: nc });
}
const ARROWS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
export function key(e: KeyboardEvent): boolean {
  if (editing || !here() || !cell) return false;
  const a = ARROWS[e.key], m = e.metaKey || e.ctrlKey;
  if (a && e.altKey) { a[0] ? insert(cell.id, "r:", cell.r + (a[0] > 0 ? 1 : 0)) : insert(cell.id, "k:", cell.c + (a[1] > 0 ? 1 : 0)); }
  else if (a) go(a[0], a[1], e.shiftKey, m);
  else if (e.key === "Tab") go(0, e.shiftKey ? -1 : 1);
  else if (e.key === "Enter") edit_();
  else if (e.key === "Escape") select(null);
  else if (e.key === "Backspace" || e.key === "Delete") eachCell(({ v: _, ...x }) => x);
  else if (m && e.key === "b") eachCell((x) => ({ ...x, b: x.b ? undefined : 1 }));
  else if (m && e.key === "i") eachCell((x) => ({ ...x, i: x.i ? undefined : 1 }));
  else if (!m && e.key.length === 1) edit_(e.key);
  else return false;
  e.preventDefault(); return true;
}
export function copy(): string | null {
  if (!here() || !cell) return null;
  const v = item(cell.id)!, out: string[] = [];
  for (let r = Math.min(cell.r, cell.r2); r <= Math.max(cell.r, cell.r2); r++) { const l: string[] = []; for (let c = Math.min(cell.c, cell.c2); c <= Math.max(cell.c, cell.c2); c++) l.push(v[keyOf(v, r, c)]?.v ?? ""); out.push(l.join("\t")); }
  return out.join("\n");
}
export function paste(text: string) {
  if (!here() || !cell) return;
  const g = text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split("\t")), v = item(cell.id)!, kv: Item = {};
  const rows = axis(v, "r:"), cols = axis(v, "k:"), w = Math.max(...g.map((l) => l.length));
  while (rows.length < cell.r + g.length) { const id = uid().slice(0, 6), o = rows[rows.length - 1].o + 1; rows.push({ id, o }); kv["r:" + id] = { o }; }
  while (cols.length < cell.c + w) { const id = uid().slice(0, 6), o = cols[cols.length - 1].o + 1; cols.push({ id, o }); kv["k:" + id] = { o, w: 120 }; }
  g.forEach((l, i) => l.forEach((x, j) => { const k = `c:${rows[cell!.r + i].id}:${cols[cell!.c + j].id}`; kv[k] = { ...(v[k] ?? {}), v: normal(x) }; }));
  edit(set(cell.id, kv));
}
export { edit_ as editCell };
