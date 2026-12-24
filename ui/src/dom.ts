export type Kid = Node | string | null | undefined | false | Kid[];
/** Petit constructeur DOM : h("div.card", {onclick}, "texte"). Le texte n'est jamais interprété comme du HTML. */
export function h<T extends HTMLElement = HTMLElement>(sel: string, attrs?: Record<string, any> | null, ...kids: Kid[]): T {
  const [tag, ...cls] = sel.split(".");
  const el = document.createElement(tag || "div") as T;
  if (cls.length) el.className = cls.join(" ");
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === "class") { if (v) el.classList.add(...String(v).trim().split(/\s+/)); }
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") for (const [p, x] of Object.entries(v)) { if (x != null) el.style.setProperty(p, String(x)); }
    else if (k in el && k !== "list" && typeof v !== "string") (el as any)[k] = v;
    else if (k === "value") (el as any).value = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  add(el, kids);
  return el;
}
function add(el: Node, kids: Kid[]) {
  for (const k of kids) {
    if (Array.isArray(k)) add(el, k);
    else if (k || k === "") el.appendChild(typeof k === "string" ? document.createTextNode(k) : k as Node);
  }
}
export function svg(tag: string, attrs: Record<string, any> = {}, ...kids: Node[]): SVGElement {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
}
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** « % carte » ou « % cartes », selon le nombre et la langue. */
export const clock = (d: Date) => d.toLocaleTimeString("fr-FR", { hour: CREA_EN ? "numeric" : "2-digit", minute: "2-digit" });
export const plural = (n: number, one: string, many: string) => ((CREA_EN ? n === 1 : n < 2) ? one : many).replace("%", String(n));
export const mod = (e: { metaKey: boolean; ctrlKey: boolean }) => (/Mac/.test(navigator.platform) ? e.metaKey : e.ctrlKey);
export const key = (mac: string) => (/Mac/.test(navigator.platform) ? mac : mac.replace("⌘", "Ctrl+").replace("⇧", "Maj+").replace("⌥", "Alt+"));

/** Suit le pointeur jusqu'au relâchement. */
export function track(e: PointerEvent, move: (e: PointerEvent) => void, end: (e: PointerEvent, cancelled: boolean) => void) {
  const mv = (x: PointerEvent) => x.pointerId === e.pointerId && move(x);
  const done = (x: Event) => {
    if ((x as PointerEvent).pointerId !== undefined && (x as PointerEvent).pointerId !== e.pointerId) return;
    removeEventListener("pointermove", mv); removeEventListener("pointerup", done); removeEventListener("pointercancel", done); removeEventListener("keydown", esc, true);
    end(x as PointerEvent, x.type !== "pointerup");
  };
  const esc = (k: KeyboardEvent) => { if (k.key === "Escape") { k.stopPropagation(); done(k); } };
  addEventListener("pointermove", mv); addEventListener("pointerup", done); addEventListener("pointercancel", done); addEventListener("keydown", esc, true);
}

/** Menu ou panneau flottant, fermé au clic extérieur ou avec Échap. */
let closeOpen: (() => void) | null = null;
/** Ferme le petit panneau ouvert, qui enregistre alors son choix. */
export const closePop = () => closeOpen?.();
export function popover(anchor: DOMRect | { x: number; y: number }, content: HTMLElement, opt: { side?: "right" | "below"; onclose?: () => void } = {}) {
  closeOpen?.();
  const el = h("div.pop", { role: "dialog" }, content);
  document.body.append(el);
  const r = "width" in anchor ? anchor : new DOMRect(anchor.x, anchor.y, 0, 0);
  const place = () => {
    const w = el.offsetWidth, hh = el.offsetHeight;
    let x = opt.side === "right" ? r.right + 8 : r.left, y = opt.side === "right" ? r.top : r.bottom + 6;
    if (opt.side !== "right" && r.height && x + w > innerWidth - 8) x = r.right - w;
    el.style.left = clamp(x, 8, Math.max(8, innerWidth - w - 8)) + "px";
    el.style.top = clamp(y, 8, Math.max(8, innerHeight - hh - 8)) + "px";
  };
  place();
  const ro = new ResizeObserver(place); ro.observe(el);
  const close = () => {
    if (closeOpen !== close) return;
    closeOpen = null; ro.disconnect(); el.remove();
    removeEventListener("pointerdown", out, true); removeEventListener("keydown", esc, true);
    opt.onclose?.();
  };
  const out = (e: Event) => { if (!el.contains(e.target as Node)) close(); };
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  addEventListener("pointerdown", out, true); addEventListener("keydown", esc, true);
  closeOpen = close;
  return close;
}
export type Entry = { icon?: Node; label: string; key?: string; on?: boolean; danger?: boolean; run: () => void } | "-" | null | false | undefined;
export function menu(anchor: DOMRect | { x: number; y: number }, entries: Entry[], opt = {}) {
  const list = h("div.menu", { role: "menu" });
  const close = popover(anchor, list, opt);
  let sep = false;
  for (const e of entries) {
    if (!e) continue;
    if (e === "-") { sep = !!list.childElementCount; continue; }
    if (sep) { list.append(h("hr")); sep = false; }
    list.append(h("button", { role: "menuitem", class: (e.danger ? "danger " : "") + (e.on ? "on" : ""), onclick: () => { close(); e.run(); } }, e.icon ?? h("i"), h("span", null, e.label), e.key ? h("kbd", null, key(e.key)) : null));
  }
  (list.firstElementChild as HTMLElement)?.focus({ preventScroll: true });
  list.addEventListener("keydown", (e) => {
    const all = [...list.querySelectorAll("button")], i = all.indexOf(document.activeElement as any);
    if (e.key === "ArrowDown") all[(i + 1) % all.length].focus(); else if (e.key === "ArrowUp") all[(i - 1 + all.length) % all.length].focus(); else return;
    e.preventDefault();
  });
  return close;
}
export function modal(cls: string, content: Kid, onclose?: () => void) {
  const back = document.activeElement as HTMLElement | null;
  const box = h("div.modal." + cls, { role: "dialog", "aria-modal": "true", tabindex: "-1" }, content);
  const veil = h("div.veil", null, box);
  document.body.append(veil);
  box.focus({ preventScroll: true });
  const close = () => { if (!veil.isConnected) return; removeEventListener("keydown", esc); veil.remove(); onclose?.(); back?.focus?.({ preventScroll: true }); };
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && document.querySelector(".veil:last-of-type") === veil) close(); };
  addEventListener("keydown", esc);
  veil.addEventListener("pointerdown", (e) => { if (e.target === veil) close(); });
  return { close, box };
}
export function toast(text: string, action?: { label: string; run: () => void }) {
  let host = document.querySelector(".toasts");
  if (!host) document.body.append((host = h("div.toasts", { role: "status" })));
  const el = h("div.toast", null, h("span", null, text), action ? h("button", { onclick: () => { el.remove(); action.run(); } }, action.label) : null);
  // Une rafale de messages ne doit pas couvrir le tableau ; ceux qui proposent une action partent en dernier.
  while (host.childElementCount > 1) ([...host.children].find((x) => !x.querySelector("button")) ?? host.firstElementChild!).remove();
  host.append(el);
  setTimeout(() => el.remove(), action ? 9000 : 4500);
}
