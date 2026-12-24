// Le plan de travail : affichage, zoom, sélection, glisser-déposer et lignes.
import { S, Item, Op, item, kids, edit, set, on, emit, uid, orderAt, topZ, readOnly, plain, send } from "./state";
import { h, svg, clamp, track, mod } from "./dom";
import { build, WIDTH } from "./cards";
import { Live, current } from "./editor";
import * as table from "./table";

export const stage = h("div.stage", { tabindex: "-1" });
const world = h("div.world"), lines = svg("svg", { class: "lines" }) as SVGSVGElement, tags = h("div.linetags"), overlay = h("div.overlay"), marquee = h("div.marquee", { hidden: true });
export const cursors = h("div.cursors");
world.append(lines, tags, cursors); stage.append(world, overlay, marquee);

const nodes = new Map<string, HTMLElement>();
const sizes = new Map<string, { w: number; h: number }>();
/** Réglages d'affichage qui ne s'enregistrent pas (lecture d'une vidéo, carte chargée…). */
const local = new Map<string, Item>();
export let live: Live | null = null;

// --- Vue --------------------------------------------------------------------------
export function applyView(smooth = false) {
  const { x, y, z } = S.view;
  world.classList.toggle("smooth", smooth);
  world.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  stage.style.setProperty("--z", String(z));
  stage.style.backgroundSize = `${20 * z * (z < 0.5 ? 4 : 1)}px ${20 * z * (z < 0.5 ? 4 : 1)}px`;
  stage.style.backgroundPosition = `${x}px ${y}px`;
  localStorage.setItem("view:" + S.board.id, JSON.stringify(S.view));
  schedule(); emit("view");
}
export const toWorld = (cx: number, cy: number) => { const r = stage.getBoundingClientRect(); return { x: (cx - r.left - S.view.x) / S.view.z, y: (cy - r.top - S.view.y) / S.view.z }; };
export function zoomAt(z: number, cx?: number, cy?: number, smooth = false) {
  const r = stage.getBoundingClientRect(), px = (cx ?? r.left + r.width / 2) - r.left, py = (cy ?? r.top + r.height / 2) - r.top;
  z = clamp(z, 0.08, 4);
  const k = z / S.view.z;
  S.view = { x: px - (px - S.view.x) * k, y: py - (py - S.view.y) * k, z };
  applyView(smooth);
}
export function bounds(ids: string[]) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const i of ids) { const r = rect(i); if (!r) continue; a = Math.min(a, r.x); b = Math.min(b, r.y); c = Math.max(c, r.x + r.w); d = Math.max(d, r.y + r.h); }
  return a === Infinity ? null : { x: a, y: b, w: c - a, h: d - b };
}
export function fit(ids = kids(""), smooth = true, max = 1) {
  const b = bounds(ids.filter((i) => item(i)?.type !== "line")), r = stage.getBoundingClientRect();
  if (!b) { S.view = { x: 60, y: 40, z: 1 }; return applyView(smooth); }
  const z = clamp(Math.min((r.width - 100) / b.w, (r.height - 100) / b.h), 0.08, max);
  S.view = { x: (r.width - b.w * z) / 2 - b.x * z, y: (r.height - b.h * z) / 2 - b.y * z, z };
  applyView(smooth);
}
export function reveal(id: string) {
  let top = id;
  for (let v = item(top); v && (v.in || v.on); v = item(top)) { if (v.in === "unsorted") { emit("unsorted", true); break; } top = v.on ?? v.in; }
  const r = rect(top);
  if (r) { const s = stage.getBoundingClientRect(); S.view = { z: Math.max(S.view.z, 0.7), x: 0, y: 0 }; S.view.x = s.width / 2 - (r.x + r.w / 2) * S.view.z; S.view.y = Math.max(s.height / 2 - (r.y + r.h / 2) * S.view.z, 60 - r.y * S.view.z); applyView(true); }
  setTimeout(() => { const el = node(id); el?.classList.add("flash"); setTimeout(() => el?.classList.remove("flash"), 1600); }, 80);
}

/** Position d'une carte posée sur le tableau (les cartes en colonne sont mesurées à l'écran). */
export function rect(id: string): { x: number; y: number; w: number; h: number } | null {
  const v = item(id);
  if (!v || v.del) return null;
  if (!v.in && !v.on) { const s = sizes.get(id) ?? { w: v.w ?? WIDTH[v.type] ?? 200, h: v.h ?? guess(v) }; return { x: v.x ?? 0, y: v.y ?? 0, ...s }; }
  const el = node(id);
  if (!el || !world.contains(el)) return v.in && v.in !== "unsorted" ? rect(v.in) : null;
  const r = el.getBoundingClientRect(), p = toWorld(r.left, r.top);
  return { ...p, w: r.width / S.view.z, h: r.height / S.view.z };
}
const guess = (v: Item) => v.type === "image" ? ((v.w ?? 300) * (v.nh || 3)) / (v.nw || 4) : v.type === "column" ? 400 : v.type === "sketch" ? 210 : 110;
export const node = (id: string) => nodes.get(id) ?? document.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(id)}"]`);

// --- Rendu ------------------------------------------------------------------------
let raf = 0;
export function schedule() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; cull(); drawLines(); handles(); }); }
const measure = new ResizeObserver((es) => {
  for (const e of es) { const el = e.target as HTMLElement; if (el.isConnected) sizes.set(el.dataset.id!, { w: el.offsetWidth, h: el.offsetHeight }); }
  schedule();
});

/** Seules les cartes proches de l'écran existent dans la page : la mémoire ne dépend pas de la taille du tableau. */
function cull() {
  if (!S.board) return;
  const r = stage.getBoundingClientRect(), z = S.view.z, mx = r.width * 0.6, my = r.height * 0.6;
  const a = (-S.view.x - mx) / z, b = (-S.view.y - my) / z, c = (r.width - S.view.x + mx) / z, d = (r.height - S.view.y + my) / z;
  const want = new Set<string>();
  for (const id of kids("")) {
    const v = item(id)!;
    if (v.type === "line") continue;
    const q = rect(id)!;
    if ((q.x < c && q.x + q.w > a && q.y < d && q.y + q.h > b) || S.sel.has(id) || keep.has(id)) want.add(id);
  }
  for (const [id, el] of nodes) if (!want.has(id) && !holds(el)) { measure.unobserve(el); el.remove(); nodes.delete(id); }
  for (const id of want) if (!nodes.has(id)) mount(id);
}
const keep = new Set<string>();
const holds = (el: HTMLElement) => (live && el.contains(live.el)) || (el.contains(document.activeElement) && document.activeElement !== el);

function place(el: HTMLElement, v: Item) {
  el.style.transform = `translate(${v.x ?? 0}px, ${v.y ?? 0}px)`;
  el.style.zIndex = String(v.z ?? 0);
  const w = v.type === "table" ? null : v.view === "card" ? v.w ?? 300 : v.w ?? WIDTH[v.type];
  el.style.width = w ? w + "px" : "max-content";
  if (v.type === "swatch") el.style.setProperty("--h", (v.h ?? 130) + "px");
}
export function make(id: string) {
  const l = local.get(id), v = item(id)!;
  if (l) S.board.items.set(id, { ...v, ...l });
  const el = build(id);
  if (l) S.board.items.set(id, v);
  mark(el);
  return el;
}
function mark(el: HTMLElement) { for (const c of [el, ...el.querySelectorAll<HTMLElement>(".card")]) c.classList.toggle("sel", S.sel.has(c.dataset.id!)); }
function mount(id: string) {
  const el = make(id), old = nodes.get(id);
  place(el, item(id)!);
  if (old) { measure.unobserve(old); old.replaceWith(el); } else world.append(el);
  nodes.set(id, el); measure.observe(el);
}
/** Carte posée sur le tableau qui contient `id`. */
const rootOf = (id: string): string | null => { let v = item(id), i = id; for (let n = 0; v && n < 6; n++) { const p = v.on ?? v.in; if (!p) return i; if (p === "unsorted") return "unsorted"; i = p; v = item(p); } return v ? i : null; };

on("items", (ids: string[], remote: boolean) => {
  const roots = new Set<string>();
  for (const id of ids) {
    const v = item(id);
    if (!v || v.del) { S.sel.delete(id); const el = nodes.get(id); if (el) { if (live && el.contains(live.el)) { live.close(); live = null; } measure.unobserve(el); el.remove(); nodes.delete(id); } if (!v) sizes.delete(id); }
    // Un parent a pu perdre ou gagner une carte : son ancien emplacement est encore à l'écran.
    const seen = document.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(id)}"]`)?.parentElement?.closest<HTMLElement>(".card")?.dataset.id;
    for (const i of [seen, id]) if (i) { const r = rootOf(i); if (r) roots.add(r); }
    if (live?.id === id && v) live.remote(v[live.k]);
  }
  for (const id of roots) {
    if (id === "unsorted") { emit("unsorted-render"); continue; }
    const el = nodes.get(id);
    if (!el) { if (item(id)?.type !== "line") schedule(); continue; }
    if (item(id)?.in) { measure.unobserve(el); el.remove(); nodes.delete(id); continue; }
    if (live && el.contains(live.el)) graft(id, el); else if (typing(el)) late.add(id); else mount(id);
  }
  schedule(); emit("select");
});
/** Une carte dont un champ est en cours de saisie n'est redessinée qu'à la sortie du champ. */
const late = new Set<string>();
const typing = (el: HTMLElement) => { const a = document.activeElement; return table.typingIn(el) || (!!a && el.contains(a) && a.matches(".field, .rename, .draft")); };
world.addEventListener("focusout", () => setTimeout(() => { for (const id of late) { const el = nodes.get(id); if (el && typing(el)) continue; late.delete(id); if (el && item(id)) mount(id); } schedule(); }, 0));
/** Redessine une carte sans interrompre le texte en cours de frappe. */
function graft(id: string, el: HTMLElement) {
  const fresh = make(id), l = live!, card = fresh.dataset.id === l.id ? fresh : fresh.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(l.id)}"]`);
  const slot = [...(card?.querySelectorAll<HTMLElement>("[data-edit]") ?? [])].find((x) => x.dataset.edit === l.k && x.closest(".card") === card);
  if (!slot) return;
  const cls = el.className; el.className = fresh.className + (cls.includes("editing") ? " editing" : ""); place(el, item(id)!);
  // Remplace tout sauf la branche qui contient l'éditeur.
  let a: HTMLElement = el, b: HTMLElement = fresh;
  while (a !== l.el) {
    const na = [...a.children].find((c) => c === l.el || c.contains(l.el)) as HTMLElement, nb = [...b.children].find((c) => c === slot || c.contains(slot)) as HTMLElement;
    if (!na || !nb) return;
    while (na.previousSibling) na.previousSibling.remove();
    while (na.nextSibling) na.nextSibling.remove();
    const all = [...b.childNodes], i = all.indexOf(nb);
    na.before(...all.slice(0, i)); na.after(...all.slice(i + 1));
    if (na !== l.el) na.className = nb.className + (na.className.includes("editing") ? " editing" : "");
    a = na; b = nb;
  }
}

export function reset() {
  live?.close(); live = null; table.reset();
  for (const el of nodes.values()) { measure.unobserve(el); el.remove(); }
  nodes.clear(); sizes.clear(); local.clear(); lines.replaceChildren(); tags.replaceChildren(); cursors.replaceChildren();
  const v = localStorage.getItem("view:" + S.board.id);
  S.view = v ? JSON.parse(v) : { x: 60, y: 40, z: 1 };
  applyView(); cull();
  if (!v && kids("").length) requestAnimationFrame(() => fit(undefined, false));
}
on("local", (id: string, kv: Item) => { local.set(id, { ...local.get(id), ...kv }); emit("items", [id], false); });

// --- Lignes -----------------------------------------------------------------------
type End = { id?: string; ax?: number; ay?: number; x: number; y: number };
const center = (e: End) => { const r = e.id && rect(e.id); return r ? { x: r.x + r.w * (e.ax ?? 0.5), y: r.y + r.h * (e.ay ?? 0.5), r, fixed: e.ax != null } : { x: e.x, y: e.y, r: null, fixed: true }; };
/** Point où le segment venant de `q` touche le bord de la carte. */
function border(p: any, q: { x: number; y: number }) {
  if (!p.r || p.fixed) return { x: p.x, y: p.y };
  const g = 6, hw = p.r.w / 2 + g, hh = p.r.h / 2 + g, dx = q.x - p.x, dy = q.y - p.y, k = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return k === Infinity ? { x: p.x, y: p.y } : { x: p.x + dx * Math.min(1, k), y: p.y + dy * Math.min(1, k) };
}
export function geometry(v: Item) {
  const A = center(v.a), B = center(v.b), m = { x: (A.x + B.x) / 2 + (v.cx ?? 0), y: (A.y + B.y) / 2 + (v.cy ?? 0) };
  const bent = v.cx || v.cy, a = border(A, bent ? m : B), b = border(B, bent ? m : A);
  const mid = bent ? m : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, q = { x: 2 * mid.x - (a.x + b.x) / 2, y: 2 * mid.y - (a.y + b.y) / 2 };
  return { a, b, mid, q, d: bent ? `M${a.x} ${a.y}Q${q.x} ${q.y} ${b.x} ${b.y}` : `M${a.x} ${a.y}L${b.x} ${b.y}` };
}
function head(p: { x: number; y: number }, q: { x: number; y: number }, w: number) {
  const t = Math.atan2(p.y - q.y, p.x - q.x), s = 7 + w * 2.4, k = 0.48;
  return `M${p.x - s * Math.cos(t - k)} ${p.y - s * Math.sin(t - k)}L${p.x} ${p.y}L${p.x - s * Math.cos(t + k)} ${p.y - s * Math.sin(t + k)}`;
}
function drawLines() {
  if (!S.board) return;
  const out: Node[] = [], lab: Node[] = [];
  for (const id of kids("")) {
    const v = item(id)!;
    if (v.type !== "line") continue;
    const g = geometry(v), w = v.weight ?? 2, col = v.color ? `var(--dot-${v.color})` : "var(--line)", on = S.sel.has(id);
    const grp = svg("g", { "data-line": id, class: on ? "on" : "", style: `z-index:${v.z ?? 0}` }, svg("path", { d: g.d, class: "hit" }), svg("path", { d: g.d, stroke: col, "stroke-width": w, "stroke-dasharray": v.dash ? `${w * 3} ${w * 3}` : null }));
    if (v.ha !== false) grp.append(svg("path", { d: head(g.b, g.q, w), stroke: col, "stroke-width": w }));
    if (v.hb) grp.append(svg("path", { d: head(g.a, g.q, w), stroke: col, "stroke-width": w }));
    if (on && !readOnly()) for (const [e, p] of [["a", g.a], ["b", g.b], ["m", g.mid]] as const) grp.append(svg("circle", { cx: p.x, cy: p.y, r: (e === "m" ? 5 : 6) / S.view.z, class: "knob", "data-end": e }));
    out.push(grp);
    if (v.label != null && labeling !== id) lab.push(h("div.linetag", { "data-tag": id, style: { left: g.mid.x + "px", top: g.mid.y + "px" } }, v.label || "Étiquette"));
  }
  lines.replaceChildren(...out);
  if (!labeling) tags.replaceChildren(...lab);
}
let labeling: string | null = null;
export function editLabel(id: string, start?: string) {
  const v = item(id)!, m = geometry(v).mid;
  labeling = id; drawLines();
  const i = h<HTMLInputElement>("input.linetag.ctl", { value: start ?? v.label ?? "", placeholder: "Étiquette", style: { left: m.x + "px", top: m.y + "px" } });
  const done = () => { if (labeling !== id) return; labeling = null; i.remove(); if ((v.label ?? "") !== i.value.trim()) edit(set(id, { label: i.value.trim() || null })); schedule(); };
  i.onblur = done; i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter" || e.key === "Escape") { done(); stage.focus(); } };
  tags.append(i); i.focus();
}

// --- Édition de texte ---------------------------------------------------------------
export async function editText(id: string, k: "text" | "cap" = "text", at?: { x: number; y: number } | "end" | "all") {
  if (readOnly() || item(id)?.lock) return;
  if (live?.id === id && live.k === k) return;
  stopEdit(); // sans attendre : la frappe rapide ne doit rien perdre
  const root = rootOf(id);
  if (root && root !== "unsorted" && !nodes.has(root)) { keep.add(root); cull(); keep.delete(root); }
  const card = node(id), el = card && [...card.querySelectorAll<HTMLElement>(`[data-edit="${k}"]`)].find((x) => x.closest(".card") === card);
  if (!el) return;
  const v = item(id)!, task = v.type === "task";
  const l: Live = new Live(el, id, k, {
    placeholder: task ? "Nouvelle tâche" : k === "cap" ? "Ajouter une légende" : "Écris quelque chose…",
    onsize: schedule, blur: () => stopEdit(), escape: () => { stopEdit(); stage.focus(); },
    enter: task ? () => { if (l.isEmpty) stopEdit(); else nextTask(id); return true; } : undefined,
    modEnter: () => { stopEdit().then(() => another(id)); },
    empty: () => { if (item(id) && k === "cap") edit(set(id, { cap: null })); else if (task || (v.type === "note" && !v.sync)) edit([{ o: "del", id }]); },
  });
  live = l; card!.classList.add("editing");
  if (!S.sel.has(id)) pick([id]);
  l.focus(at ?? "end");
}
export async function stopEdit() {
  const l = live;
  if (!l) return;
  live = null;
  node(l.id)?.classList.remove("editing");
  const saved = l.close(), before = item(l.id)?.[l.k]?.d;
  if (item(l.id)) emit("items", [l.id], false);
  await saved;
  if (item(l.id) && item(l.id)![l.k]?.d !== before && S.board.id === l.board) emit("items", [l.id], false);
}
function nextTask(id: string) {
  const v = item(id)!, l = kids(v.in), n = uid();
  edit([{ o: "new", id: n, v: { type: "task", in: v.in, o: orderAt(v.in, l.indexOf(id) + 1), text: "", ...(v.ind ? { ind: v.ind } : {}) } }]);
  editText(n);
}
/** ⌘ Entrée : crée une carte du même type à la suite. */
export function another(id: string) {
  const v = item(id);
  if (!v || readOnly()) return;
  if (v.type === "task") return nextTask(id);
  const n = uid(), t = ["note", "column", "todo", "link", "swatch"].includes(v.type) ? v.type : v.type === "board" ? "board" : "note";
  const base: Item = { type: t, ...(v.color ? { color: v.color } : {}), ...(t === "note" ? { text: "" } : {}), ...(t === "swatch" ? { hex: v.hex } : {}), ...(t === "column" ? { title: "" } : {}) };
  const r = rect(id);
  Object.assign(base, v.in ? { in: v.in, o: orderAt(v.in, kids(v.in).indexOf(id) + 1) } : t === "note" || t === "link" ? { x: v.x, y: snap((r?.y ?? 0) + (r?.h ?? 100) + 20), w: v.w } : { x: snap(v.x + (r?.w ?? 200) + 20), y: v.y, w: v.w });
  if (!base.w) delete base.w;
  if (!v.in) base.z = topZ();
  emit("create", n, base);
}
on("edit", (id: string) => editText(id));
on("settext", (id: string, k: string, d: any) => { const t = item(id)![k]; send("text", { b: S.board.id, id, k, r: t.r, d }).then((r) => { if (r.ok) { S.board.items.set(id, { ...item(id)!, [k]: { r: r.r, d } }); emit("items", [id], false); } }); });

// --- Sélection ----------------------------------------------------------------------
export function pick(ids: string[], add = false) {
  if (table.cell && !ids.includes(table.cell.id)) { table.commit(); table.select(null); }
  if (!add) S.sel.clear();
  for (const i of ids) if (add && S.sel.has(i) && ids.length === 1) S.sel.delete(i); else S.sel.add(i);
  document.querySelectorAll<HTMLElement>(".card").forEach((c) => c.classList.toggle("sel", S.sel.has(c.dataset.id!)));
  schedule(); emit("select");
}
/** La carte et, si elle est groupée, toutes celles de son groupe. */
export function pack(id: string): string[] {
  const v = item(id), g = v && !v.in && v.grp;
  return g ? kids("").filter((i) => item(i)!.grp === g) : [id];
}
export const snap = (n: number) => (S.settings.grid === false ? Math.round(n) : Math.round(n / 10) * 10);

// --- Glisser-déposer ------------------------------------------------------------------
type Drop = { kind: "slot"; id: string; at: number } | { kind: "board"; ref: string } | { kind: "trash" } | { kind: "attach"; id: string } | { kind: "canvas" } | { kind: "none" };
const bar = h("div.dropbar");
let hot: Element | null = null;
const heat = (el: Element | null) => { if (hot !== el) { hot?.classList.remove("hot"); hot = el; el?.classList.add("hot"); } };

export function findDrop(x: number, y: number, types: string[], skip: Set<string>): Drop {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  bar.remove();
  if (!el) { heat(null); return { kind: "none" }; }
  const target = el.closest<HTMLElement>("[data-drop]");
  if (target) {
    const d = target.dataset.drop!;
    heat(target);
    if (d === "trash") return { kind: "trash" };
    if (d === "unsorted") { const s = target.querySelector<HTMLElement>(".slot"); return slotAt(s!, "unsorted", y, skip); }
    return { kind: "board", ref: d };
  }
  const card = el.closest<HTMLElement>(".card"), slot = el.closest<HTMLElement>(".slot") ?? card?.querySelector<HTMLElement>(":scope > .slot");
  if (types.every((t) => t === "comment") && card && !skip.has(card.dataset.id!) && card.dataset.type !== "column") { heat(card); return { kind: "attach", id: card.dataset.id! }; }
  if (card?.dataset.type === "board" && !skip.has(card.dataset.id!)) {
    const r = card.getBoundingClientRect(), v = item(card.dataset.id!)!;
    // Dans une colonne, les bords d'une vignette servent à insérer avant ou après.
    if (!v.in || (y > r.top + r.height * 0.25 && y < r.top + r.height * 0.75)) { heat(card); return { kind: "board", ref: v.ref }; }
  }
  const box = slot?.dataset.slot;
  if (box && !skip.has(box)) {
    const kind = item(box)?.type;
    const ok = kind === "todo" ? types.every((t) => t === "task") : kind === "column" ? types.every((t) => !["column", "task", "ink", "line"].includes(t)) : box === "unsorted";
    if (ok) { heat(slot!.closest(".card")); return slotAt(slot!, box, y, skip); }
  }
  const col = el.closest<HTMLElement>('.card[data-type="column"].folded');
  if (col && !skip.has(col.dataset.id!) && types.every((t) => !["column", "task"].includes(t))) { heat(col); return { kind: "slot", id: col.dataset.id!, at: 1e9 }; }
  heat(null);
  return stage.contains(el) ? { kind: "canvas" } : { kind: "none" };
}
function slotAt(slot: HTMLElement, id: string, y: number, skip: Set<string>): Drop {
  const cards = ([...slot.children] as HTMLElement[]).filter((c) => c.classList.contains("card") && !skip.has(c.dataset.id!));
  let at = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
  if (at < 0) at = cards.length;
  if (cards[at]) cards[at].before(bar); else slot.append(bar);
  return { kind: "slot", id, at };
}
export const endDrop = () => { bar.remove(); heat(null); stage.classList.remove("dragging"); guides.replaceChildren(); };

const guides = h("div.guides"); world.append(guides);
/** Alignement magnétique sur les cartes voisines. */
function align(b: { x: number; y: number; w: number; h: number }, others: { x: number; y: number; w: number; h: number }[]) {
  const t = 6 / S.view.z; let dx = 0, dy = 0, bx = t, by = t, gx: number | null = null, gy: number | null = null;
  for (const o of others) {
    for (const p of [o.x, o.x + o.w / 2, o.x + o.w]) for (const q of [b.x, b.x + b.w / 2, b.x + b.w]) if (Math.abs(p - q) < bx) { bx = Math.abs(p - q); dx = p - q; gx = p; }
    for (const p of [o.y, o.y + o.h / 2, o.y + o.h]) for (const q of [b.y, b.y + b.h / 2, b.y + b.h]) if (Math.abs(p - q) < by) { by = Math.abs(p - q); dy = p - q; gy = p; }
  }
  guides.replaceChildren(...[gx != null && h("i.gv", { style: { left: gx + "px" } }), gy != null && h("i.gh", { style: { top: gy + "px" } })].filter(Boolean) as Node[]);
  return { dx: gx != null ? dx : null, dy: gy != null ? dy : null };
}

export function dragCards(e: PointerEvent, ids: string[], copy: boolean) {
  const tops = ids.filter((i) => item(i) && !item(i)!.lock && !ids.includes(item(i)!.in));
  if (!tops.length || readOnly()) return;
  const start = toWorld(e.clientX, e.clientY), skip = new Set(tops), types = tops.map((i) => item(i)!.type);
  const boxes = tops.filter((i) => item(i)!.type !== "line").map((i) => ({ id: i, r: rect(i) ?? screenRect(i) }));
  const free = tops.filter((i) => item(i)!.type === "line");
  if (!boxes.length && !free.length) return;
  const all = boxes.length ? boxes.reduce((a, { r }) => ({ x: Math.min(a.x, r.x), y: Math.min(a.y, r.y), x2: Math.max(a.x2, r.x + r.w), y2: Math.max(a.y2, r.y + r.h) }), { x: Infinity, y: Infinity, x2: -Infinity, y2: -Infinity }) : { x: 0, y: 0, x2: 0, y2: 0 };
  const near = kids("").filter((i) => !skip.has(i) && item(i)!.type !== "line" && nodes.has(i)).map((i) => rect(i)!);
  const ghosts = boxes.map(({ id, r }) => {
    const g = make(id); g.classList.add("ghost"); g.style.width = r.w + "px"; g.style.zIndex = "99999"; world.append(g);
    if (!copy) node(id)?.classList.add("lifted");
    return { id, g, r };
  });
  stage.classList.add("dragging");
  const kept = [...tops]; kept.forEach((i) => keep.add(i));
  let dx = 0, dy = 0, drop: Drop = { kind: "canvas" }, last = e;
  const update = (m: PointerEvent) => {
    last = m;
    const p = toWorld(m.clientX, m.clientY); dx = p.x - start.x; dy = p.y - start.y;
    drop = findDrop(m.clientX, m.clientY, types, copy ? new Set() : skip);
    if (drop.kind === "canvas") {
      const b = { x: all.x + dx, y: all.y + dy, w: all.x2 - all.x, h: all.y2 - all.y }, g = m.metaKey || m.ctrlKey ? { dx: null, dy: null } : align(b, near);
      dx = g.dx != null ? dx + g.dx : snap(b.x) - all.x; dy = g.dy != null ? dy + g.dy : snap(b.y) - all.y;
    } else guides.replaceChildren();
    const small = drop.kind === "board" || drop.kind === "trash" || drop.kind === "attach";
    for (const { g, r } of ghosts) { g.style.transform = `translate(${r.x + dx}px, ${r.y + dy}px) ${small ? "scale(.5)" : ""}`; g.classList.toggle("into", small); }
    emit("drag", tops, dx, dy);
  };
  const auto = setInterval(() => { // défilement automatique au bord
    const r = stage.getBoundingClientRect(), k = 14, sx = last.clientX < r.left + 30 && last.clientX > r.left ? k : last.clientX > r.right - 30 && last.clientX < r.right ? -k : 0, sy = last.clientY < r.top + 30 && last.clientY > r.top ? k : last.clientY > r.bottom - 30 ? -k : 0;
    if (sx || sy) { S.view.x += sx; S.view.y += sy; applyView(); update(last); }
  }, 16);
  track(e, update, (_, cancelled) => {
    clearInterval(auto);
    ghosts.forEach(({ g, id }) => { g.remove(); node(id)?.classList.remove("lifted"); });
    kept.forEach((i) => keep.delete(i));
    endDrop(); emit("drag", null);
    if (cancelled) return;
    // Une note déplacée pendant sa saisie quitte sa place à l'écran : l'éditeur se rouvre là où elle arrive.
    const l = live && tops.includes(live.id) && !copy && drop.kind !== "canvas" && drop.kind !== "none" ? live : null;
    if (l) { l.opt.empty = undefined; stopEdit(); }
    land(tops, drop, dx, dy, boxes, copy);
    if (l && drop.kind === "slot") editText(l.id);
  });
}
function screenRect(id: string) { const r = node(id)!.getBoundingClientRect(), p = toWorld(r.left, r.top); return { ...p, w: r.width / S.view.z, h: r.height / S.view.z }; }

async function land(ids: string[], drop: Drop, dx: number, dy: number, boxes: { id: string; r: any }[], copy: boolean) {
  const at = new Map(boxes.map((b) => [b.id, b.r]));
  const pos = (id: string, i: number): Item => {
    const v = item(id)!, r = at.get(id);
    if (drop.kind === "slot") return { in: drop.id, o: orderAt(drop.id, drop.at, copy ? new Set() : new Set(ids)) + i * 1e-4, x: null, y: null, on: null };
    if (v.type === "line") return Object.fromEntries((["a", "b"] as const).filter((e) => !v[e].id).map((e) => [e, { ...v[e], x: v[e].x + dx, y: v[e].y + dy }]));
    return { x: Math.round(r.x + dx), y: Math.round(r.y + dy), in: null, on: null, z: v.in ? topZ() : v.z ?? null };
  };
  if (drop.kind === "none") return;
  if (drop.kind === "trash") return remove(ids);
  if (drop.kind === "attach") return edit(ids.flatMap((i) => set(i, { on: drop.id, in: null })));
  if (drop.kind === "board") return moveTo(ids, drop.ref, copy);
  if (copy) {
    const over = Object.fromEntries(ids.map((i, n) => [i, pos(i, n)]));
    const made: string[] = await send("transfer", { src: S.board.id, ids, dst: S.board.id, copy: true, set: over });
    await new Promise((r) => setTimeout(r, 30));
    return pick(made);
  }
  const ops: Op[] = ids.flatMap((id, n) => set(id, pos(id, n)));
  // Une tâche posée sur le tableau devient une liste à elle seule.
  if (drop.kind === "canvas") for (const id of ids) if (item(id)!.type === "task") {
    const l = uid(), r = at.get(id)!; ops.splice(0, ops.length, ...ops.filter((o) => o.id !== id), { o: "new", id: l, v: { type: "todo", x: Math.round(r.x + dx), y: Math.round(r.y + dy), z: topZ() } }, ...set(id, { in: l, o: 1 }));
  }
  edit(ops);
}
export async function moveTo(ids: string[], ref: string, copy = false) {
  if (ref === S.board.id) return;
  const over = Object.fromEntries(ids.map((i, n) => [i, { in: "unsorted", o: Date.now() + n, on: null }]));
  try {
    await send("transfer", { src: S.board.id, ids, dst: ref, copy, set: over });
    const title = S.board.infos[ref]?.title ?? S.board.path.find((p) => p.id === ref)?.title ?? "l'autre tableau";
    emit("toast", `${ids.length > 1 ? ids.length + " cartes déplacées" : "Carte déplacée"} vers les idées à trier de « ${title} »`, { label: "Ouvrir", run: () => emit("open", ref) });
  } catch (e: any) { emit("toast", e.message); }
}
export function remove(ids: string[]) {
  const l = ids.filter((i) => item(i) && !item(i)!.lock), t = Date.now();
  if (!l.length) return;
  const ends = kids("").filter((i) => { const v = item(i)!; return v.type === "line" && !l.includes(i) && (l.includes(v.a.id) || l.includes(v.b.id)); });
  edit([...l, ...ends].flatMap((i) => set(i, { del: t, delBy: S.me.id })));
  S.sel.clear(); emit("select");
}

function dragLine(e: PointerEvent, id: string, end: "a" | "b" | "m") {
  const v0 = item(id)!, from = toWorld(e.clientX, e.clientY);
  let v = v0, hover = 0, target = "";
  track(e, (m) => {
    const p = toWorld(m.clientX, m.clientY);
    if (end === "m") v = { ...v0, cx: (v0.cx ?? 0) + p.x - from.x, cy: (v0.cy ?? 0) + p.y - from.y };
    else {
      const other = center(v0[end === "a" ? "b" : "a"]);
      const card = (document.elementsFromPoint(m.clientX, m.clientY).find((x) => (x as HTMLElement).closest?.(".world .card")) as HTMLElement)?.closest<HTMLElement>(".card"), cid = card?.dataset.id;
      heat(card ?? null);
      if (cid && cid !== v0[end === "a" ? "b" : "a"].id) {
        if (target !== cid + Math.round(p.x / 8) + Math.round(p.y / 8)) { target = cid + Math.round(p.x / 8) + Math.round(p.y / 8); hover = Date.now(); }
        const r = rect(cid)!;
        v = { ...v0, [end]: { id: cid, x: p.x, y: p.y, ...(Date.now() - hover > 450 ? { ax: clamp((p.x - r.x) / r.w, 0, 1), ay: clamp((p.y - r.y) / r.h, 0, 1) } : {}) } };
        const again = target; setTimeout(() => { if (target === again && hot) { v = { ...v0, [end]: { id: cid, x: p.x, y: p.y, ax: clamp((p.x - r.x) / r.w, 0, 1), ay: clamp((p.y - r.y) / r.h, 0, 1) } }; S.board.items.set(id, v); drawLines(); } }, 470);
      } else {
        target = "";
        if (m.shiftKey) Math.abs(p.x - other.x) > Math.abs(p.y - other.y) ? (p.y = other.y) : (p.x = other.x);
        v = { ...v0, [end]: { x: Math.round(p.x), y: Math.round(p.y) } };
      }
    }
    S.board.items.set(id, v); drawLines();
  }, (_, no) => {
    target = ""; heat(null);
    S.board.items.set(id, v0);
    if (no) return drawLines();
    const kv = end === "m" ? { cx: Math.round(v.cx ?? 0), cy: Math.round(v.cy ?? 0) } : { [end]: v[end] };
    edit(set(id, kv));
  });
}
function newLine(e: PointerEvent, from: string) {
  const id = uid(), p = toWorld(e.clientX, e.clientY);
  edit([{ o: "new", id, v: { type: "line", a: { id: from, x: p.x, y: p.y }, b: { x: p.x, y: p.y } } }]);
  pick([id]); dragLine(e, id, "b");
}

function resize(e: PointerEvent, id: string) {
  const v = item(id)!, r = rect(id)!, start = toWorld(e.clientX, e.clientY), el = node(id)!;
  let kv: Item = {};
  track(e, (m) => {
    const p = toWorld(m.clientX, m.clientY), w = clamp(snap(r.w + p.x - start.x), v.type === "image" || v.type === "swatch" || v.type === "ink" ? 40 : 140, 2400);
    kv = { w };
    if (v.type === "swatch") { kv.h = clamp(snap((v.h ?? 130) + p.y - start.y), 40, 1200); el.style.setProperty("--h", kv.h + "px"); }
    if (v.type === "ink") kv.w = Math.round(r.w * Math.max(0.1, Math.max(w / r.w, (r.h + p.y - start.y) / r.h)));
    el.style.width = kv.w + "px"; schedule();
  }, (_, no) => { if (no || !Object.keys(kv).length) place(el, v); else edit(set(id, kv)); });
}

// --- Pointeur -------------------------------------------------------------------------
let space = false;
export const setSpace = (v: boolean) => { space = v; stage.classList.toggle("grab", v); };
export function pan(e: PointerEvent) {
  const v = { ...S.view };
  stage.classList.add("grabbing");
  track(e, (m) => { S.view.x = v.x + m.clientX - e.clientX; S.view.y = v.y + m.clientY - e.clientY; applyView(); }, () => stage.classList.remove("grabbing"));
}
/** Après un glisser, le relâchement ne doit pas compter comme un clic sur le bouton ou le lien saisi. */
function muteClick() {
  const mute = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
  const free = () => { removeEventListener("pointerup", free); removeEventListener("pointercancel", free); setTimeout(() => removeEventListener("click", mute, true)); };
  addEventListener("click", mute, true); addEventListener("pointerup", free); addEventListener("pointercancel", free);
}
/** Choisir une cellule redessine le tableur, ce qui empêche le double-clic du navigateur : il se compte donc ici. */
let tapped = { cell: "", at: 0 };
export function tapCell(td: HTMLElement) {
  const cell = [table.cell?.id, td.dataset.r, td.dataset.c].join(), twice = tapped.cell === cell && Date.now() - tapped.at < 500;
  tapped = { cell, at: twice ? 0 : Date.now() };
  if (twice && !document.querySelector(".cellin")) table.editCell();
}
/**
 * Commun au tableau et au panneau « À trier ». Une carte se déplace d'où qu'on la prenne : un clic choisit,
 * un glisser déplace, un double-clic modifie. Seuls le texte en cours de saisie et les lecteurs gardent le pointeur.
 */
export function cardPointer(e: PointerEvent) {
  const t = e.target as HTMLElement;
  if (live && live.el.contains(t)) return;
  const card = t.closest<HTMLElement>(".card");
  if (!card) return;
  const id = card.dataset.id!, v = item(id);
  if (!v) return;
  if (t.closest(".handle")) { e.preventDefault(); return resize(e, S.sel.values().next().value!); }
  if (t.closest("iframe, audio, .composer.live") || (t.matches("input") && t === document.activeElement)) return;
  // La barre de lecture d'une vidéo est en bas de l'image.
  if (t.matches("video") && e.clientY > t.getBoundingClientRect().bottom - 56 * S.view.z) return;
  const td = t.matches("input") ? null : t.closest("td[data-r]"), field = t.closest<HTMLInputElement>(".field");
  // Dans un tableur déjà actif, glisser étend la sélection de cellules ; il se déplace alors par ses en-têtes.
  if (td && (e.button || e.shiftKey || table.cell?.id === id)) { table.pointer(e); if (!e.button && !e.shiftKey) { const up = (u: PointerEvent) => { removeEventListener("pointerup", up); if (Math.hypot(u.clientX - e.clientX, u.clientY - e.clientY) < 4) tapCell(td as HTMLElement); }; addEventListener("pointerup", up); } if (!S.sel.has(id)) { S.sel.clear(); S.sel.add(id); emit("select"); mark(card); } return; }
  // Boutons, liens et cases gardent leur clic : seul un glisser les concerne ici.
  const button = !!t.closest(".ctl") && !td && !field, writing = live?.id === id;
  if (button && (e.button || e.shiftKey)) return;
  const ids = v.type === "msg" ? v.in : id, list = v.type === "task" && !t.closest(".tgrip") && item(v.in)?.type === "todo" ? v.in as string : null;
  const root = list ?? ids, was = S.sel.has(id), inList = !!list && S.sel.has(list);
  if (!button && !writing) {
    if (!was) { if (!inList || e.shiftKey) pick(pack(ids), e.shiftKey); } else if (e.shiftKey) { pick([ids], true); return; }
    (document.activeElement as HTMLElement)?.blur?.();
    stage.focus({ preventScroll: true });
  }
  if (e.button !== 0 || e.shiftKey) return;
  if (!button) e.preventDefault();
  const alt = e.altKey, th = e.pointerType === "touch" ? 8 : 4;
  const mv = (m: PointerEvent) => {
    if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) <= th) return;
    off(); muteClick();
    if (!S.sel.has(root)) pick(pack(root));
    dragCards(e, [...S.sel], alt);
  };
  const up = () => {
    off();
    if (button || writing) return;
    if (inList || (was && S.sel.size > 1)) pick([ids]);
    if (td) { table.choose(td as HTMLElement); tapCell(td as HTMLElement); }
    // Un lien ou un lieu encore vide n'attend que sa saisie.
    else if (field && !field.value && field.closest(".lform") && !readOnly()) field.focus();
  };
  const off = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); removeEventListener("pointercancel", off); };
  addEventListener("pointermove", mv); addEventListener("pointerup", up); addEventListener("pointercancel", off);
}
/** Double-clic sur une carte : modifie le titre ou le texte visé, ou ouvre la carte. */
export function cardDouble(e: MouseEvent, card: HTMLElement) {
  const t = e.target as HTMLElement, field = t.closest<HTMLInputElement>(".field") ?? (t.closest(".ctl") ? null : t.closest(".chead"))?.querySelector<HTMLInputElement>(".field");
  if (field) { if (!readOnly() && field !== document.activeElement) { field.focus(); field.select(); } return; }
  if (!t.closest(".ctl")) emit("activate", card.dataset.id, e, t);
}
// Un lien ou une image pris dans une carte ne doit pas lancer le glisser du système.
addEventListener("dragstart", (e) => { const t = e.target as Node, el = t instanceof Element ? t : t.parentElement; if (el?.closest(".card") && !live?.el.contains(el)) e.preventDefault(); });
stage.addEventListener("pointerdown", (e) => {
  const t = e.target as HTMLElement;
  if (e.button === 1 || (space && e.button === 0)) { e.preventDefault(); return pan(e); }
  if (S.presenting) return;
  const knob = (t as any).dataset?.end, line = t.closest("[data-line]")?.getAttribute("data-line") ?? (t as any).dataset?.tag;
  if (line && item(line)) {
    e.preventDefault(); stopEdit(); stage.focus({ preventScroll: true });
    if (knob && !readOnly() && !item(line)!.lock) return dragLine(e, line, knob);
    if (!S.sel.has(line) || e.shiftKey) pick(pack(line), e.shiftKey);
    if (e.button === 0 && !item(line)!.a.id && !item(line)!.b.id) { const mv = (m: PointerEvent) => { if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 4) { off(); dragCards(e, [...S.sel], false); } }, off = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", off); }; addEventListener("pointermove", mv); addEventListener("pointerup", off); }
    return;
  }
  if (t.closest(".wire")) { e.preventDefault(); return newLine(e, S.sel.values().next().value!); }
  if (t.closest(".handle")) { e.preventDefault(); return resize(e, S.sel.values().next().value!); }
  if (t.closest(".card")) return cardPointer(e);
  if (t.closest(".ctl")) return;
  // Fond du tableau : sélection au lasso.
  e.preventDefault(); stopEdit(); (document.activeElement as HTMLElement)?.blur?.(); stage.focus({ preventScroll: true });
  if (!e.shiftKey) pick([]);
  if (e.button !== 0) return;
  const s = stage.getBoundingClientRect(), base = new Set(S.sel);
  track(e, (m) => {
    const x = Math.min(e.clientX, m.clientX), y = Math.min(e.clientY, m.clientY), w = Math.abs(m.clientX - e.clientX), hh = Math.abs(m.clientY - e.clientY);
    marquee.hidden = w + hh < 5; Object.assign(marquee.style, { left: x - s.left + "px", top: y - s.top + "px", width: w + "px", height: hh + "px" });
    const a = toWorld(x, y), b = toWorld(x + w, y + hh), hit = new Set(base);
    for (const i of kids("")) { const v = item(i)!; if (v.type === "line") { const g = geometry(v); if (g.mid.x > a.x && g.mid.x < b.x && g.mid.y > a.y && g.mid.y < b.y) hit.add(i); continue; } const r = rect(i)!; if (r.x < b.x && r.x + r.w > a.x && r.y < b.y && r.y + r.h > a.y) hit.add(i); }
    const packs = new Set([...hit].map((i) => item(i)?.grp).filter(Boolean)); if (packs.size) for (const i of kids("")) if (packs.has(item(i)!.grp)) hit.add(i);
    if (hit.size !== S.sel.size || [...hit].some((i) => !S.sel.has(i))) pick([...hit]);
  }, () => { marquee.hidden = true; });
});
stage.addEventListener("dblclick", (e) => {
  const t = e.target as HTMLElement;
  if (S.presenting) { const c = t.closest<HTMLElement>('.card[data-type="board"]'); if (c) emit("open", item(c.dataset.id!)!.ref); return; }
  const line = t.closest("[data-line]")?.getAttribute("data-line") ?? (t as any).dataset?.tag;
  if (line) { if ((t as any).dataset?.end === "m") return edit(set(line, { cx: null, cy: null })); return readOnly() ? undefined : editLabel(line); }
  if (t.closest("[data-table]")) return;
  const card = t.closest<HTMLElement>(".card");
  if (card) return cardDouble(e, card);
  if (t.closest(".ctl,.overlay > *") || readOnly()) return;
  const p = toWorld(e.clientX, e.clientY);
  emit("create", uid(), { type: "note", x: snap(p.x - 20), y: snap(p.y - 16), z: topZ(), text: "" });
});
stage.addEventListener("wheel", (e) => {
  const scroller = (e.target as HTMLElement).closest<HTMLElement>(".tscroll.live, .msgs");
  if (scroller && !e.ctrlKey && scroller.scrollHeight > scroller.clientHeight + 1) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) return zoomAt(S.view.z * Math.exp(-clamp(e.deltaY, -60, 60) * 0.01), e.clientX, e.clientY);
  const k = e.deltaMode ? 24 : 1;
  S.view.x -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k; S.view.y -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k;
  applyView();
}, { passive: false });
// Pincement sur trackpad dans WebKit.
let g0 = 1;
stage.addEventListener("gesturestart", (e: any) => { e.preventDefault(); g0 = S.view.z; });
stage.addEventListener("gesturechange", (e: any) => { e.preventDefault(); zoomAt(g0 * e.scale, e.clientX, e.clientY); });

// Poignées de la carte sélectionnée, à taille constante quel que soit le zoom.
function handles() {
  const id = S.sel.size === 1 ? [...S.sel][0] : null, v = id ? item(id) : null, r = id && v && !v.in && !v.on && v.type !== "line" && !readOnly() && nodes.has(id) ? rect(id) : null;
  if (!r || v!.lock || stage.classList.contains("dragging")) return overlay.replaceChildren();
  const x = S.view.x + r.x * S.view.z, y = S.view.y + r.y * S.view.z, w = r.w * S.view.z, hh = r.h * S.view.z;
  if (!overlay.childElementCount) overlay.append(h("button.wire", { title: "Tirer pour relier à une autre carte", tabindex: "-1" }), h("i.handle", { title: "Redimensionner" }));
  const [a, b] = overlay.children as any as HTMLElement[];
  a.style.transform = `translate(${x + w}px, ${y}px)`; b.style.transform = `translate(${x + w}px, ${y + hh}px)`;
  b.hidden = v!.type === "table" || (v!.type === "board") || (v!.type === "doc" && v!.view !== "card");
}
on("select", handles); on("view", handles); on("items", () => requestAnimationFrame(handles));
new ResizeObserver(() => S.board && schedule()).observe(stage);
export { current, plain, mod };
