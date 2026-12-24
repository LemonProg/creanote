// Dessin à main levée et formes : sur le tableau, dans un croquis ou sur une image.
import { getStroke } from "perfect-freehand";
import { h, svg } from "./dom";
import { icon, Icon } from "./icons";
import { uid } from "./state";

/** Un trait : `p` = "x,y,pression;…" en dixièmes, `c` = couleur, `w` = épaisseur, `t` = ordre.
 *  Une forme a en plus `k` = son type et `f` = pleine. Ses points suivent son contour : une version plus
 *  ancienne, qui ignore `k`, la montre alors comme un trait à main levée. */
export type Stroke = { p: string; c: string; w: number; t: number; k?: Shape; f?: boolean };
export type Shape = "line" | "arrow" | "rect" | "oval" | "tri" | "star";
const cache = new Map<string, string>();
export function strokePath(s: Stroke) {
  const key = (s.k ?? "") + s.w + "|" + s.p;
  let d = cache.get(key);
  if (d === undefined) {
    const pts = s.p.split(";").map((x) => x.split(",").map((n) => +n / 10));
    d = s.k ? shapePath(s.k, pts) : outline(pts, s.w);
    if (cache.size > 2000) cache.clear();
    cache.set(key, d);
  }
  return d;
}
function outline(pts: number[][], w: number) {
  const o = getStroke(pts, { size: w, thinning: 0.45, smoothing: 0.55, streamline: 0.35, simulatePressure: pts.every((p) => p[2] === 0.5) });
  if (!o.length) return "";
  let d = `M${o[0][0].toFixed(1)} ${o[0][1].toFixed(1)}Q`;
  for (let i = 0; i < o.length; i++) { const a = o[i], b = o[(i + 1) % o.length]; d += `${a[0].toFixed(1)} ${a[1].toFixed(1)} ${((a[0] + b[0]) / 2).toFixed(1)} ${((a[1] + b[1]) / 2).toFixed(1)} `; }
  return d + "Z";
}
/** Le tracé d'un trait ou d'une forme, prêt à poser dans un <svg>. */
export function strokeEl(s: Stroke, key?: string) {
  const c = s.c === "encre" ? "var(--ink)" : s.c, d = strokePath(s);
  return svg("path", s.k ? { d, fill: s.f ? c : "none", stroke: c, "stroke-width": s.w, "stroke-linejoin": "round", "stroke-linecap": "round", "data-s": key } : { d, fill: c, "data-s": key });
}
const CLOSED: Shape[] = ["rect", "oval", "tri", "star"];
/** Contour d'une forme tirée de `a` à `b`. `exact` : carré, cercle, ou angle multiple de 45°. */
function shapePoints(k: Shape, a: number[], b: number[], w: number, exact: boolean) {
  let dx = b[0] - a[0], dy = b[1] - a[1];
  if (!CLOSED.includes(k)) {
    const len = Math.hypot(dx, dy); let r = Math.atan2(dy, dx);
    if (exact) r = Math.round(r / (Math.PI / 4)) * (Math.PI / 4);
    const end = [a[0] + Math.cos(r) * len, a[1] + Math.sin(r) * len]; if (k === "line") return [a, end];
    const n = Math.min(w * 3 + 6, len * 0.6), wing = (s: number) => [end[0] - Math.cos(r + s) * n, end[1] - Math.sin(r + s) * n];
    return [a, end, wing(0.5), end, wing(-0.5)];
  }
  if (exact) { const n = Math.max(Math.abs(dx), Math.abs(dy)); dx = dx < 0 ? -n : n; dy = dy < 0 ? -n : n; }
  const x = Math.min(a[0], a[0] + dx), y = Math.min(a[1], a[1] + dy), W = Math.abs(dx), H = Math.abs(dy);
  const ring = (n: number, r: (i: number) => number) => Array.from({ length: n + 1 }, (_, i) => { const t = (i / n) * 2 * Math.PI - Math.PI / 2; return [0.5 + r(i) * Math.cos(t), 0.5 + r(i) * Math.sin(t)]; });
  let pts = k === "rect" ? [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]] : k === "tri" ? [[0.5, 0], [1, 1], [0, 1], [0.5, 0]] : k === "oval" ? ring(32, () => 0.5) : ring(10, (i) => (i % 2 ? 0.2 : 0.5));
  // Les pointes d'une étoile ne touchent pas les bords de son cadre : on l'étire pour qu'elle le remplisse.
  if (k === "star") { const X = pts.map((p) => p[0]), Y = pts.map((p) => p[1]), x0 = Math.min(...X), y0 = Math.min(...Y), sx = Math.max(...X) - x0, sy = Math.max(...Y) - y0; pts = pts.map((p) => [(p[0] - x0) / sx, (p[1] - y0) / sy]); }
  return pts.map((p) => [x + p[0] * W, y + p[1] * H]);
}
function shapePath(k: Shape, pts: number[][]) {
  if (k === "oval") {
    const X = pts.map((p) => p[0]), Y = pts.map((p) => p[1]), x = Math.min(...X), y = Math.min(...Y), rx = (Math.max(...X) - x) / 2, ry = (Math.max(...Y) - y) / 2;
    return `M${x} ${y + ry}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0Z`;
  }
  return "M" + pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("L") + (CLOSED.includes(k) ? "Z" : "");
}
const pack = (pts: number[][]) => pts.map((p) => `${Math.round(p[0] * 10)},${Math.round(p[1] * 10)},${Math.round((p[2] ?? 0.5) * 100) / 10}`).join(";");
/** Écarte les points qui n'apportent rien (moins d'un tiers de pixel). */
function thin(pts: number[][]) {
  const out = [pts[0]];
  for (const p of pts.slice(1, -1)) { const q = out[out.length - 1]; if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 1.2) out.push(p); }
  if (pts.length > 1) out.push(pts[pts.length - 1]);
  return out;
}
export const PENS = ["encre", "#d64545", "#e08a1e", "#d9b400", "#2f9e64", "#2b7bd1", "#8154c7", "#ffffff"];
const SIZES = [3, 6, 12, 24];
const SHAPES: [Shape, Icon, string][] = [["line", "slash", "Ligne (L)"], ["arrow", "arrowup", "Flèche (F)"], ["rect", "rect", "Rectangle (R)"], ["oval", "oval", "Ellipse (O)"], ["tri", "tri", "Triangle (T)"], ["star", "star", "Étoile (S)"]];
const KEYS: Record<string, Shape> = { l: "line", f: "arrow", r: "rect", o: "oval", t: "tri", s: "star" };

/** Termine le dessin en cours, qui n'est enregistré qu'à ce moment. */
export const finishDrawing = () => finish?.();
let finish: (() => void) | null = null;

/**
 * Dessin SVG (ceux de Claude) affiché élément par élément, pour en effacer un seul. Le texte vient du cœur,
 * qui n'y laisse que des formes. Isolé dans un « shadow root » : ni ses styles ni ses identifiants ne se mêlent
 * à ceux de l'application.
 */
function vector(img: HTMLElement, text: string) {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml").documentElement as unknown as SVGSVGElement;
  const host = h("div.vector"); host.style.cssText = img.style.cssText; img.style.visibility = "hidden"; img.after(host);
  const root = host.attachShadow({ mode: "open" }), css = document.createElement("style"), box = h("div");
  css.textContent = "div{all:initial;display:block;width:100%;height:100%}svg{display:block;width:100%!important;height:100%!important}svg *{pointer-events:visiblePainted!important}";
  root.append(css, box);
  const parts = (el: Element) => [...el.querySelectorAll("path,rect,circle,ellipse,line,polyline,polygon,text,use")].filter((x) => !x.closest("defs,clipPath,mask,pattern,symbol"));
  const index = new Map<Element, number>();
  const without = (gone: Set<number>) => { const c = doc.cloneNode(true) as SVGSVGElement; parts(c).forEach((x, i) => { if (gone.has(i)) x.remove(); else index.set(x, i); }); return c; };
  const paint = (gone: Set<number>) => { index.clear(); box.replaceChildren(without(gone)); };
  paint(new Set());
  return {
    paint, index,
    at: (x: number, y: number) => root.elementsFromPoint(x, y).map((el) => el.closest("text") ?? el).find((el) => index.has(el)),
    /** Un fond : il couvre presque tout le dessin. */
    wide: (el: Element) => { const a = el.getBoundingClientRect(), b = host.getBoundingClientRect(), over = (p: number, q: number, r: number, s: number) => (Math.min(q, s) - Math.max(p, r)) / (s - r); return over(a.left, a.right, b.left, b.right) > 0.85 && over(a.top, a.bottom, b.top, b.bottom) > 0.85; },
    text: (gone: Set<number>) => new XMLSerializer().serializeToString(without(gone)),
    stop: () => { host.remove(); img.style.visibility = ""; },
  };
}

/**
 * Surface de dessin posée sur `host`. `point` convertit une position écran vers les unités du dessin.
 */
export function surface(host: HTMLElement, opt: { box: () => { w: number; h: number }; scale: () => number; strokes: Record<string, Stroke>; bar: HTMLElement; done: () => void; point: (e: PointerEvent) => [number, number] }) {
  const list: Record<string, Stroke> = { ...opt.strokes };
  type State = { list: Record<string, Stroke>; gone: Set<number> };
  const undo: State[] = [], redo: State[] = [];
  /** Dessin de Claude sous les traits, et ceux de ses éléments qui sont effacés. */
  let pic: ReturnType<typeof vector> | null = null, gone = new Set<number>();
  let tool: "pen" | "eraser" | Shape = "pen", drawer: "pen" | Shape = "pen", full = false, color = "encre", last = PENS[1], width = 1;
  const layer = svg("svg", { class: "drawing" }) as SVGSVGElement;
  host.append(layer);
  const paint = () => {
    const { w, h: hh } = opt.box();
    layer.setAttribute("viewBox", `0 0 ${w} ${hh}`);
    layer.setAttribute("preserveAspectRatio", "none");
    layer.replaceChildren(...Object.entries(list).sort((a, b) => a[1].t - b[1].t).map(([k, s]) => strokeEl(s, k)));
  };
  const now = (): State => ({ list: { ...list }, gone: new Set(gone) });
  const keep = () => { undo.push(now()); redo.length = 0; };
  const swap = (from: State[], to: State[]) => { const s = from.pop(); if (!s) return; to.push(now()); for (const k in list) delete list[k]; Object.assign(list, s.list); gone = s.gone; paint(); pic?.paint(gone); };

  // --- Gomme : les traits sous le pointeur, sinon l'élément visible du dessin de Claude.
  const under = (x: number, y: number) => { const s = document.elementsFromPoint(x, y).filter((el) => (el as SVGElement).dataset?.s && layer.contains(el)); return { s, p: s.length ? undefined : pic?.at(x, y) }; };
  let aimed: [SVGElement, string][] = [];
  /** Estompe ce que la gomme effacerait. */
  const aim = (e?: PointerEvent) => {
    for (const [el, was] of aimed) el.style.opacity = was;
    const u = e && tool === "eraser" ? under(e.clientX, e.clientY) : null;
    aimed = (u ? [...u.s, ...(u.p ? [u.p] : [])] : []).map((el) => { const x = el as SVGElement, was = x.style.opacity; x.style.opacity = "0.35"; return [x, was]; });
  };
  const rub = (e: PointerEvent) => {
    aim();
    // Un élément effacé reste en place, invisible, jusqu'au relâchement : ce qu'il cachait n'est pas effacé dans la foulée.
    const ghosts = new Set<Element>(), first = under(e.clientX, e.clientY), mine = first.s.length > 0, back = first.p && pic!.wide(first.p) ? first.p : null;
    let [x0, y0] = [e.clientX, e.clientY], moved = false;
    const drop = (el: Element) => {
      if (ghosts.has(el)) return;
      if (!ghosts.size) keep();
      ghosts.add(el); (el as SVGElement).style.opacity = "0";
      const k = (el as SVGElement).dataset.s; if (k && layer.contains(el)) delete list[k]; else gone.add(pic!.index.get(el)!);
    };
    const at = (x: number, y: number) => { const u = under(x, y); u.s.forEach(drop); if (u.p && !mine && !pic!.wide(u.p)) drop(u.p); };
    at(x0, y0);
    return {
      move: (x: PointerEvent) => {
        const n = Math.ceil(Math.hypot(x.clientX - x0, x.clientY - y0) / 4);
        if (Math.hypot(x.clientX - e.clientX, x.clientY - e.clientY) > 4) moved = true;
        for (let i = 1; i <= n; i++) at(x0 + ((x.clientX - x0) * i) / n, y0 + ((x.clientY - y0) * i) / n);
        [x0, y0] = [x.clientX, x.clientY];
      },
      // Un fond ne s'efface que d'un clic, jamais au passage.
      up: () => { if (back && !moved) drop(back); if (ghosts.size) { paint(); pic?.paint(gone); } },
    };
  };

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    layer.setPointerCapture(e.pointerId);
    const pts: number[][] = [];
    const k = opt.scale(), erase = tool === "eraser" || (e.buttons & 32) !== 0;
    const at = (x: PointerEvent) => [...opt.point(x), x.pointerType === "pen" ? x.pressure || 0.5 : 0.5];
    const w = SIZES[width] * k, shape = tool === "pen" || tool === "eraser" ? null : tool, gum = erase ? rub(e) : null;
    let live: SVGElement | null = null, made: Stroke | null = null;
    const show = (s: Stroke) => { const el = strokeEl(s); live ? live.replaceWith(el) : layer.append(el); live = el; };
    const mv = (x: PointerEvent) => {
      if (gum) return gum.move(x);
      if (shape) {
        const a = pts[0] ?? (pts[0] = at(e)), b = at(x);
        if (Math.hypot(x.clientX - e.clientX, x.clientY - e.clientY) < 4 && !made) return;
        return show((made = { p: pack(shapePoints(shape, a.slice(0, 2), b.slice(0, 2), w, x.shiftKey)), c: color, w, t: Date.now(), k: shape, ...(full && CLOSED.includes(shape) ? { f: true } : {}) }));
      }
      for (const c of x.getCoalescedEvents?.().length ? x.getCoalescedEvents() : [x]) pts.push(at(c));
      if (!live) layer.append((live = svg("path", { fill: color === "encre" ? "var(--ink)" : color })));
      live.setAttribute("d", outline(pts, w));
    };
    const up = () => {
      layer.removeEventListener("pointermove", mv); layer.removeEventListener("pointerup", up); layer.removeEventListener("pointercancel", up);
      if (gum) return gum.up();
      if (shape && !made) return;
      keep();
      list["s:" + uid().slice(0, 8)] = made ?? { p: pack(thin(pts)), c: color, w, t: Date.now() };
      paint();
    };
    mv(e);
    layer.addEventListener("pointermove", mv); layer.addEventListener("pointerup", up); layer.addEventListener("pointercancel", up);
  };
  layer.addEventListener("pointerdown", down);
  layer.addEventListener("pointermove", (e) => { if (!e.buttons) aim(e); });
  layer.addEventListener("pointerleave", () => aim());

  const btn = (ic: Icon, title: string, run: () => void, on = false) => h("button", { title, "aria-pressed": String(on), class: on ? "on" : "", onclick: run }, icon(ic, 18));
  const pick = (t: typeof tool) => { tool = t; if (t !== "eraser") drawer = t; aim(); bar(); };
  const bar = () => opt.bar.replaceChildren(
    btn("pencil", "Stylo (D)", () => pick("pen"), tool === "pen"), btn("eraser", "Gomme (E)", () => pick("eraser"), tool === "eraser"), h("i.sep"),
    ...SHAPES.map(([t, ic, name]) => btn(ic, name, () => pick(t), tool === t)),
    h("button", { title: "Forme pleine (P)", "aria-pressed": String(full), class: full ? "on" : "", disabled: !CLOSED.includes(drawer as Shape), onclick: () => { full = !full; bar(); } }, icon("fill", 18)), h("i.sep"),
    ...SIZES.map((s, i) => h("button", { title: `Épaisseur ${i + 1}`, class: width === i ? "on" : "", onclick: () => { width = i; bar(); } }, h("span.dot", { style: { width: 4 + i * 4 + "px", height: 4 + i * 4 + "px" } }))), h("i.sep"),
    ...PENS.map((c) => h("button.pen", { title: "Couleur", class: c === color ? "on" : "", onclick: () => { if (c !== color) last = color; color = c; pick(drawer); } }, h("span", { style: { background: c === "encre" ? "var(--ink)" : c } }))), h("i.sep"),
    btn("undo", "Annuler", () => swap(undo, redo)), btn("redo", "Rétablir", () => swap(redo, undo)), h("button.primary", { onclick: opt.done }, "Terminer"));
  const keys = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && k === "z") e.shiftKey ? swap(redo, undo) : swap(undo, redo);
    else if (e.metaKey || e.ctrlKey) return;
    else if (k === "d") pick("pen"); else if (k === "e") pick("eraser"); else if (KEYS[k]) pick(KEYS[k]); else if (k === "p") full = !full; else if (k === "x") [color, last] = [last, color];
    else if (/^[1-4]$/.test(k)) width = +k - 1; else if (k === "escape") opt.done(); else return;
    e.preventDefault(); e.stopImmediatePropagation(); bar();
  };
  addEventListener("keydown", keys, true);
  paint(); bar();
  finish = opt.done;
  return {
    list, paint,
    /** Rend effaçables les éléments du dessin SVG que montre `img`. */
    picture: (img: HTMLElement, text: string) => { pic = vector(img, text); },
    /** Le dessin sans ses éléments effacés, ou rien s'il n'a pas changé. */
    rest: () => (pic && gone.size ? pic.text(gone) : null),
    stop: () => { finish = null; pic?.stop(); removeEventListener("keydown", keys, true); layer.remove(); opt.bar.replaceChildren(); },
  };
}
