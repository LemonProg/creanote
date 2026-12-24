// Les gestes au doigt sur le tableau : un doigt fait défiler, deux zooment, un appui long prend une carte.
import { S, item, emit, readOnly } from "../state";
import * as C from "../canvas";
import * as table from "../table";

type P = { x: number; y: number };
const LONG = 380, NEAR = 9;

/** `look` : sur une page web en lecture seule, un appui n'a qu'un sens et rien ne se prend. */
export function fingers(look?: (t: HTMLElement) => void) {
  const stage = C.stage, on = new Map<number, P>();
  let pan: { x: number; y: number; vx: number; vy: number; at: number } | null = null, pinch: { d: number; z: number; x: number; y: number } | null = null, press: any = 0, tap: { t: HTMLElement; p: P; at: number } | null = null, coast = 0, held = false, last = "";
  const mid = () => { const [a, b] = [...on.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  const quiet = () => { clearTimeout(press); press = 0; };
  const shift = (dx: number, dy: number) => { S.view.x += dx; S.view.y += dy; C.applyView(); };

  // Safari annonce aussi le pincement à sa façon : le compter deux fois ferait zoomer trop vite.
  for (const g of ["gesturestart", "gesturechange", "gestureend"]) stage.addEventListener(g, (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
  addEventListener("pointerdown", (e) => { last = e.pointerType; }, true);
  stage.addEventListener("dblclick", (e) => { if (last === "touch" && !(e.target as HTMLElement).closest(".ProseMirror")) e.stopImmediatePropagation(); }, true);
  stage.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || stage.classList.contains("drawingmode") || held) return;
    const t = e.target as HTMLElement;
    cancelAnimationFrame(coast);
    if (on.size === 0) {
      // Le texte en cours de saisie, les poignées et les zones qui défilent seules gardent le doigt.
      if (t.closest(".ProseMirror, .handle, .wire, .knob, .texthost, .zoom, .minimap, .tscroll.live, .drawbar, .cellin, input:focus, iframe") || (t as any).dataset?.end) return;
    }
    e.stopImmediatePropagation();
    if (!t.closest(".ctl")) e.preventDefault();
    on.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (on.size === 2) { quiet(); tap = null; pan = null; const m = mid(); pinch = { ...m, z: S.view.z }; return; }
    if (on.size > 2) return;
    tap = { t, p: { x: e.clientX, y: e.clientY }, at: Date.now() };
    pan = { x: e.clientX, y: e.clientY, vx: 0, vy: 0, at: e.timeStamp };
    const card = t.closest<HTMLElement>(".card"), id = card?.dataset.id;
    if (!id || t.closest(".ctl:not(td):not(.field)") || S.presenting || look) return;
    press = setTimeout(() => {
      if (!tap || !item(id)) return;
      const root = item(id)!.type === "msg" ? item(id)!.in : id;
      navigator.vibrate?.(12); tap = null; pan = null; on.delete(e.pointerId);
      if (!S.sel.has(root)) C.pick(C.pack(root), many);
      if (readOnly()) return;
      held = true; const free = (u: PointerEvent) => { if (u.pointerId !== e.pointerId) return; held = false; removeEventListener("pointerup", free, true); removeEventListener("pointercancel", free, true); };
      addEventListener("pointerup", free, true); addEventListener("pointercancel", free, true);
      C.dragCards(e, [...S.sel], false);
    }, LONG);
  }, true);

  addEventListener("pointermove", (e) => {
    const p = on.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (tap && Math.hypot(e.clientX - tap.p.x, e.clientY - tap.p.y) < NEAR) return;
    if (tap) { quiet(); tap = null; }
    p.x = e.clientX; p.y = e.clientY;
    if (pinch && on.size >= 2) {
      const m = mid(); S.view.x += m.x - pinch.x; S.view.y += m.y - pinch.y; pinch.x = m.x; pinch.y = m.y;
      return C.zoomAt((pinch.z * m.d) / Math.max(20, pinch.d), m.x, m.y);
    }
    if (!pan) return;
    const dt = Math.max(1, e.timeStamp - pan.at); pan.vx = pan.vx * 0.6 + (dx / dt) * 0.4; pan.vy = pan.vy * 0.6 + (dy / dt) * 0.4; pan.at = e.timeStamp;
    shift(dx, dy);
  });
  const up = (e: PointerEvent) => {
    if (!on.delete(e.pointerId)) return;
    quiet();
    if (pinch) { pinch = null; const l = [...on.values()][0]; if (l) pan = { ...l, vx: 0, vy: 0, at: e.timeStamp }; tap = null; return; }
    if (tap) { const x = tap; tap = null; pan = null; if (e.type === "pointerup") look ? look(x.t) : touch(x.t, e); return; }
    if (!pan) return;
    let { vx, vy } = pan, t = performance.now(); const still = e.timeStamp - pan.at > 60; pan = null;
    // Un glisser ne doit pas finir en clic sur le bouton visé au départ.
    const mute = (c: Event) => { c.stopPropagation(); c.preventDefault(); }; addEventListener("click", mute, true); setTimeout(() => removeEventListener("click", mute, true));
    if (still || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const go = (n: number) => { const d = Math.min(40, n - t); t = n; vx *= Math.exp(-d / 320); vy *= Math.exp(-d / 320); if (Math.hypot(vx, vy) < 0.03) return; shift(vx * d, vy * d); coast = requestAnimationFrame(go); };
    coast = requestAnimationFrame(go);
  };
  addEventListener("pointerup", up); addEventListener("pointercancel", up);

  /** Un appui bref : ouvre un tableau, choisit une carte, puis la modifie au deuxième appui. */
  function touch(t: HTMLElement, e: PointerEvent) {
    if (S.presenting) { const c = t.closest<HTMLElement>('.card[data-type="board"]'); if (c) emit("open", item(c.dataset.id!)!.ref); return; }
    const line = t.closest("[data-line]")?.getAttribute("data-line") ?? (t as any).dataset?.tag;
    if (line && item(line)) { C.stopEdit(); return S.sel.has(line) && !many && !readOnly() ? C.editLabel(line) : C.pick([line], many); }
    const card = t.closest<HTMLElement>(".card"), id = card?.dataset.id, v = id && item(id), td = t.closest<HTMLElement>("td[data-r]"), field = t.closest<HTMLInputElement>(".field");
    if (!v) { if (t.closest(".ctl")) return; C.stopEdit(); (document.activeElement as HTMLElement)?.blur?.(); choose(false); return C.pick([]); }
    if (t.closest(".ctl") && !td && !field) return;
    const was = S.sel.has(id!), root = v.type === "msg" ? v.in : id!;
    if (field && was && !many) return;
    if (many) return C.pick(C.pack(root), true);
    C.stopEdit();
    if (v.type === "board") return emit("open", v.ref);
    if (v.type === "doc") return emit("activate", id, e, t);
    if (td && was) { table.choose(td); return C.tapCell(td); }
    if (!was) return C.pick(C.pack(root));
    if (S.sel.size > 1) return C.pick([root]);
    emit("activate", id, e, t);
  }
}
/** « Choisir plusieurs » : chaque appui ajoute ou retire une carte, jusqu'à un appui à côté. */
export let many = false;
export const choose = (v: boolean) => { if (many !== v) { many = v; document.body.classList.toggle("many", v); emit("select"); } };

/** Le clavier recouvre l'écran sans le réduire sur iPhone : la page suit la partie visible. */
export function keyboard() {
  const v = window.visualViewport; if (!v) return;
  const fit = () => {
    const open = innerHeight - v.height > 120 || (document.activeElement as HTMLElement)?.isContentEditable === true;
    document.documentElement.style.setProperty("--vh", v.height + "px"); document.documentElement.style.setProperty("--vt", v.offsetTop + "px");
    document.body.classList.toggle("typing", open && !!document.activeElement?.matches("input,textarea,.ProseMirror"));
    requestAnimationFrame(caret);
  };
  v.addEventListener("resize", fit); v.addEventListener("scroll", fit); addEventListener("focusin", () => setTimeout(fit, 60)); addEventListener("focusout", () => setTimeout(fit, 60)); fit();
}
/** Garde la ligne en cours de saisie à l'écran. */
export function caret() {
  const l = C.live; if (!l || !C.stage.contains(l.el)) return;
  const s = C.stage.getBoundingClientRect(); let r: { top: number; bottom: number; left: number };
  try { r = l.view.coordsAtPos(l.view.state.selection.head); } catch { return; }
  let dx = 0, dy = 0; const card = l.el.getBoundingClientRect();
  if (r.bottom > s.bottom - 24) dy = s.bottom - 24 - r.bottom; else if (r.top < s.top + 60) dy = s.top + 60 - r.top;
  if (r.left > s.right - 24) dx = s.right - 24 - r.left; else if (r.left < s.left + 16) dx = s.left + 16 - Math.min(r.left, Math.max(card.left, r.left - 40));
  if (dx || dy) { S.view.x += dx; S.view.y += dy; C.applyView(); }
}
/** iPhone n'ouvre le clavier que pendant un appui : un champ caché le retient le temps de créer la carte. */
let hold: HTMLInputElement | null = null;
export function grab() {
  hold ??= Object.assign(document.createElement("input"), { className: "hold", tabIndex: -1 }); hold.setAttribute("aria-hidden", "true");
  document.body.append(hold); hold.focus({ preventScroll: true }); const h = hold; setTimeout(() => { if (document.activeElement === h) h.blur(); h.remove(); }, 1500);
}
