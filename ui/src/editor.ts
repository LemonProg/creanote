// Texte riche : modèle à blocs plats, converti de et vers le format `[[texte, attributs], …]`
// partagé avec le cœur. Chaque bloc se termine par un "\n" qui porte son type.
import { Schema, Node as PMNode, Fragment, Slice } from "prosemirror-model";
import { EditorState, Plugin, TextSelection, Command } from "prosemirror-state";
import { EditorView, Decoration, DecorationSet } from "prosemirror-view";
import { StepMap } from "prosemirror-transform";
import { keymap } from "prosemirror-keymap";
import { baseKeymap, toggleMark, splitBlock } from "prosemirror-commands";
import { inputRules, InputRule } from "prosemirror-inputrules";
import { S, send, emit, item, present } from "./state";
import { h, clamp } from "./dom";
import { openExternal } from "./api";

const BR = "\u2028";
const valued = (tag: string, dom: (v: any) => any, extra: any = {}) => ({ attrs: { v: {} }, ...extra, toDOM: (m: any) => dom(m.attrs.v) });
export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    block: {
      content: "inline*", group: "block", attrs: { k: { default: "p" }, al: { default: null }, in: { default: 0 }, dn: { default: false } },
      parseDOM: [
        { tag: "h1", attrs: { k: "h1" } }, { tag: "h2,h3,h4,h5,h6", attrs: { k: "h2" } },
        { tag: "li", getAttrs: (d: any) => ({ k: d.closest("ol") ? "ol" : "ul", in: clamp(depth(d) - 1, 0, 6) }) },
        { tag: "blockquote", attrs: { k: "quote" } }, { tag: "pre", preserveWhitespace: "full" as const, attrs: { k: "code" } },
        { tag: "div[data-k]", priority: 60, getAttrs: (d: any) => ({ k: d.dataset.k, al: d.dataset.al || null, in: +d.dataset.in || 0, dn: d.dataset.dn === "1" }) },
        { tag: "p" }, { tag: "div" },
      ],
      toDOM: (n) => ["div", blockAttrs(n.attrs), 0],
    },
    text: { group: "inline" },
    br: { inline: true, group: "inline", selectable: false, parseDOM: [{ tag: "br" }], toDOM: () => ["br"], leafText: () => BR },
  },
  marks: {
    a: valued("a", (v) => ["a", { href: v, title: v }, 0], { inclusive: false, parseDOM: [{ tag: "a[href]", getAttrs: (d: any) => (/^(https?|mailto):/i.test(d.href) ? { v: d.href } : false) }] }),
    m: valued("span", (v) => ["span", { class: "mention", "data-m": v }, 0], { inclusive: false }),
    cm: valued("span", (v) => ["span", { class: "commented", "data-cm": v }, 0], { inclusive: false }),
    col: valued("span", (v) => ["span", { class: "ink-" + v }, 0]),
    hl: valued("mark", (v) => ["mark", { class: "hl-" + v }, 0]),
    b: { parseDOM: [{ tag: "strong" }, { tag: "b" }], toDOM: () => ["strong", 0] },
    i: { parseDOM: [{ tag: "em" }, { tag: "i" }], toDOM: () => ["em", 0] },
    u: { parseDOM: [{ tag: "u" }], toDOM: () => ["u", 0] },
    s: { parseDOM: [{ tag: "s" }, { tag: "del" }], toDOM: () => ["s", 0] },
    c: { parseDOM: [{ tag: "code" }], toDOM: () => ["code", 0] },
  },
});
const depth = (d: Element | null) => { let n = 0; for (; d; d = d.parentElement) if (/^(UL|OL)$/.test(d.tagName)) n++; return n; };
function blockAttrs(a: any): Record<string, string> {
  const o: Record<string, string> = { class: "b " + a.k, "data-k": a.k };
  if (a.al) o["data-al"] = a.al;
  if (a.in) { o["data-in"] = a.in; o.style = `--in:${a.in}`; }
  if (a.dn) o["data-dn"] = "1";
  return o;
}

type Delta = [string, Record<string, any>][];
export function toDoc(d: Delta): PMNode {
  const blocks: PMNode[] = [];
  let run: PMNode[] = [];
  const close = (a: any = {}) => { blocks.push(schema.node("block", { k: a.k ?? "p", al: a.al ?? null, in: a.in ?? 0, dn: !!a.dn }, run)); run = []; };
  for (const [text, a] of d ?? []) {
    const marks = Object.entries(a).filter(([k]) => schema.marks[k]).map(([k, v]) => schema.marks[k].create(v === true ? null : { v }));
    text.split("\n").forEach((t, i, all) => {
      t.split(BR).forEach((x, j) => { if (j) run.push(schema.node("br", null, undefined, marks)); if (x) run.push(schema.text(x, marks)); });
      if (i < all.length - 1) close(a);
    });
  }
  if (run.length || !blocks.length) close();
  return schema.node("doc", null, blocks);
}
export function toDelta(doc: PMNode): Delta {
  const out: Delta = [];
  const push = (t: string, a: Record<string, any>) => {
    const last = out[out.length - 1];
    if (last && JSON.stringify(last[1]) === JSON.stringify(a)) last[0] += t; else out.push([t, a]);
  };
  doc.forEach((b) => {
    b.forEach((n) => {
      const a: Record<string, any> = {};
      for (const m of n.marks) a[m.type.name] = m.attrs.v ?? true;
      push(n.isText ? n.text!.replace(/\n/g, " ") : BR, a);
    });
    const { k, al, in: ind, dn } = b.attrs, a: Record<string, any> = {};
    if (k !== "p") a.k = k; if (al) a.al = al; if (ind) a.in = ind; if (dn) a.dn = true;
    push("\n", a);
  });
  return out;
}

/** Affichage sans éditeur, avec exactement les mêmes classes. */
export function renderText(d: Delta): HTMLElement {
  const el = h("div.text");
  const doc = toDoc(d);
  doc.forEach((b) => {
    const { style, ...attrs } = blockAttrs(b.attrs) as any;
    const node = h("div", attrs);
    if (style) node.setAttribute("style", style);
    b.forEach((n) => {
      let leaf: Node = n.isText ? document.createTextNode(n.text!) : document.createElement("br");
      for (const m of [...n.marks].reverse()) {
        const [tag, at] = (m.type.spec.toDOM as any)(m, true);
        const w = document.createElement(tag);
        if (at && typeof at === "object") for (const [k, v] of Object.entries(at)) w.setAttribute(k, String(v));
        w.append(leaf); leaf = w;
      }
      node.append(leaf);
    });
    if (!b.childCount) node.append(document.createElement("br"));
    el.append(node);
  });
  return el;
}

/** Coche ou décoche la n-ième case d'un texte affiché. */
export function toggleCheck(d: Delta, index: number): Delta {
  const doc = toDoc(d), blocks: PMNode[] = [];
  doc.forEach((b, _, i) => blocks.push(i === index ? b.type.create({ ...b.attrs, dn: !b.attrs.dn }, b.content) : b));
  return toDelta(schema.node("doc", null, blocks));
}

// --- Commandes ----------------------------------------------------------------
const blocksIn = (s: EditorState) => { const l: number[] = []; s.doc.nodesBetween(s.selection.from, s.selection.to, (n, p) => { if (n.type.name === "block") l.push(p); return false; }); return l; };
export const setBlock = (attrs: any): Command => (s, dispatch) => {
  const at = blocksIn(s), key = Object.keys(attrs)[0];
  const same = at.every((p) => s.doc.nodeAt(p)!.attrs[key] === attrs[key]);
  if (dispatch) {
    const tr = s.tr;
    for (const p of at) { const n = s.doc.nodeAt(p)!; tr.setNodeMarkup(p, null, { ...n.attrs, ...(same ? (key === "k" ? { k: "p", in: 0, dn: false } : { [key]: null }) : attrs) }); }
    dispatch(tr.scrollIntoView());
  }
  return true;
};
const indent = (by: number): Command => (s, dispatch) => {
  const at = blocksIn(s).filter((p) => /^(ul|ol|check)$/.test(s.doc.nodeAt(p)!.attrs.k));
  if (!at.length) return false;
  if (dispatch) { const tr = s.tr; for (const p of at) { const n = s.doc.nodeAt(p)!; tr.setNodeMarkup(p, null, { ...n.attrs, in: clamp(n.attrs.in + by, 0, 6) }); } dispatch(tr); }
  return true;
};
export const setMark = (name: string, v: any): Command => (s, dispatch) => {
  const { from, to, empty } = s.selection, type = schema.marks[name];
  if (dispatch) {
    const tr = s.tr;
    if (empty) { tr.removeStoredMark(type); if (v) tr.addStoredMark(type.create({ v })); }
    else { tr.removeMark(from, to, type); if (v) tr.addMark(from, to, type.create({ v })); }
    dispatch(tr);
  }
  return true;
};
const enter: Command = (s, dispatch) => {
  const { $from, empty } = s.selection, b = $from.parent, k = b.attrs.k;
  if (empty && !b.content.size && k !== "p") { dispatch?.(s.tr.setNodeMarkup($from.before(), null, { k: "p", al: b.attrs.al, in: 0, dn: false })); return true; }
  return splitBlock(s, dispatch && ((tr) => {
    const p = tr.selection.$from;
    const next = /^(h1|h2)$/.test(k) && $from.parentOffset === b.content.size ? { k: "p", in: 0 } : { k, in: b.attrs.in };
    tr.setNodeMarkup(p.before(), null, { ...b.attrs, ...next, dn: false });
    dispatch(tr);
  }));
};
const backspace: Command = (s, dispatch) => {
  const { $from, empty } = s.selection, b = $from.parent;
  if (!empty || $from.parentOffset || b.attrs.k === "p") return false;
  dispatch?.(s.tr.setNodeMarkup($from.before(), null, { ...b.attrs, k: "p", in: 0, dn: false }));
  return true;
};
const br: Command = (s, dispatch) => { dispatch?.(s.tr.replaceSelectionWith(schema.node("br")).scrollIntoView()); return true; };

const rule = (re: RegExp, attrs: any) => new InputRule(re, (s, m, from, to) => {
  const $p = s.doc.resolve(from);
  if ($p.parent.attrs.k !== "p") return null;
  return s.tr.delete(from, to).setNodeMarkup($p.before(), null, { ...$p.parent.attrs, ...attrs });
});
const wrap = (re: RegExp, mark: string) => new InputRule(re, (s, m, from, to) => {
  const pre = m[0].length - m[0].trimStart().length;
  return s.tr.replaceWith(from + pre, to, schema.text(m[1], [schema.marks[mark].create()])).removeStoredMark(schema.marks[mark]);
});
const rules = inputRules({ rules: [
  rule(/^#\s$/, { k: "h1" }), rule(/^##\s$/, { k: "h2" }), rule(/^[-*.•]\s$/, { k: "ul" }), rule(/^1[.)]\s$/, { k: "ol" }),
  rule(/^\[\s?\]\s$/, { k: "check" }), rule(/^>\s$/, { k: "quote" }), rule(/^```\s$/, { k: "code" }),
  wrap(/(?:^|\s)\*\*([^*]+)\*\*$/, "b"), wrap(/(?:^|\s)`([^`]+)`$/, "c"),
  new InputRule(/(?:^|\s)(https?:\/\/\S+)\s$/, (s, m, from, to) => { const st = from + m[0].indexOf(m[1]); return s.tr.insertText(" ", to).addMark(st, st + m[1].length, schema.marks.a.create({ v: m[1] })); }),
] });

function keys(live: Live) {
  const o: Record<string, Command> = {
    "Mod-b": toggleMark(schema.marks.b), "Mod-i": toggleMark(schema.marks.i), "Mod-u": toggleMark(schema.marks.u),
    "Mod-Shift-x": toggleMark(schema.marks.s), "Mod-e": toggleMark(schema.marks.c),
    "Mod-j": (s, d) => setMark("hl", s.doc.rangeHasMark(s.selection.from, s.selection.to, schema.marks.hl) ? null : "jaune")(s, d),
    "Mod-Shift-1": setBlock({ k: "h1" }), "Mod-Shift-2": setBlock({ k: "h2" }), "Mod-Shift-0": setBlock({ k: "p" }), "Mod-Shift-9": setBlock({ k: "small" }),
    "Mod-Shift-u": setBlock({ k: "ul" }), "Mod-Shift-o": setBlock({ k: "ol" }), "Mod-Shift-l": setBlock({ k: "check" }),
    "Mod->": setBlock({ k: "code" }), "Mod-Shift-.": setBlock({ k: "code" }), "Mod-\"": setBlock({ k: "quote" }), "Mod-Shift-'": setBlock({ k: "quote" }),
    "Mod-\\": setBlock({ al: "center" }), "Mod-k": () => { emit("link-prompt", live); return true; },
    Tab: indent(1), "Shift-Tab": indent(-1), Backspace: backspace, "Shift-Enter": br,
    Enter: (s, d) => live.opt.enter?.() || enter(s, d),
    "Mod-Enter": () => { live.opt.modEnter?.(); return true; },
    Escape: () => { live.opt.escape?.(); return true; },
    "Mod-z": () => { live.flush().then(() => emit("undo")); return true; },
    "Mod-Shift-z": () => { live.flush().then(() => emit("redo")); return true; },
  };
  return keymap(o);
}

type Opt = { enter?: () => boolean; modEnter?: () => void; escape?: () => void; empty?: () => void; placeholder?: string; blur?: () => void; onsize?: () => void };

function diff(a: PMNode, b: PMNode) {
  const start = a.content.findDiffStart(b.content);
  if (start === null) return null;
  let { a: ea, b: eb } = a.content.findDiffEnd(b.content)!;
  const over = start - Math.min(ea, eb);
  if (over > 0) { ea += over; eb += over; }
  return { from: start, to: ea, slice: b.slice(start, eb), size: eb - start };
}

/** Éditeur branché en direct sur un texte du tableau. */
export class Live {
  view: EditorView;
  private base: PMNode;
  private rev: number;
  private timer: any;
  private busy: Promise<void> | null = null;
  private dead = false;
  readonly board = S.board.id;

  constructor(public el: HTMLElement, public id: string, public k: "text" | "cap", public opt: Opt = {}) {
    const t = item(id)?.[k] ?? { r: 0, d: [] };
    this.rev = t.r;
    this.base = toDoc(t.d);
    el.replaceChildren();
    this.view = new EditorView({ mount: el }, {
      state: EditorState.create({ doc: this.base, plugins: [rules, mentions(this), keys(this), keymap(baseKeymap), placeholder(opt.placeholder ?? "")] }),
      dispatchTransaction: (tr) => {
        this.view.updateState(this.view.state.apply(tr));
        if (tr.docChanged && !tr.getMeta("remote")) this.later();
        if (tr.docChanged) opt.onsize?.();
        emit("caret", this);
      },
      handleClickOn: (_v, pos, node, npos, e) => {
        if (node.attrs.k === "check" && (e.target as HTMLElement).dataset?.k === "check" && e.offsetX < 22 + node.attrs.in * 20) {
          this.view.dispatch(this.view.state.tr.setNodeMarkup(npos, null, { ...node.attrs, dn: !node.attrs.dn })); return true;
        }
        const a = (e.target as HTMLElement).closest("a");
        if (a && (e.metaKey || e.ctrlKey)) { openExternal(a.href); return true; }
        return false;
      },
      handlePaste: (v, e) => {
        const t = e.clipboardData?.getData("text/plain").trim() ?? "";
        if (/^https?:\/\/\S+$/.test(t)) {
          const { from, to, empty } = v.state.selection, mark = schema.marks.a.create({ v: t });
          v.dispatch(empty ? v.state.tr.replaceSelectionWith(schema.text(t, [mark]), false) : v.state.tr.addMark(from, to, mark)); return true;
        }
        return false;
      },
      handleDOMEvents: { blur: () => { setTimeout(() => { if (!this.dead && !this.view.hasFocus() && document.hasFocus() && !document.activeElement?.closest(".keep-edit")) opt.blur?.(); }, 0); return false; } },
      attributes: { spellcheck: "true" },
    });
    current = this;
    emit("caret", this);
  }
  focus(at: "end" | "all" | { x: number; y: number } = "end") {
    const v = this.view;
    let sel = at === "all" ? TextSelection.create(v.state.doc, 1, v.state.doc.content.size - 1) : TextSelection.atEnd(v.state.doc);
    if (typeof at === "object") { const p = v.posAtCoords({ left: at.x, top: at.y }); if (p) sel = TextSelection.near(v.state.doc.resolve(p.pos)); }
    v.dispatch(v.state.tr.setSelection(sel));
    v.focus();
  }
  run(c: Command) { c(this.view.state, this.view.dispatch, this.view); this.view.focus(); }
  get isEmpty() { return !this.view.state.doc.textContent.trim(); }

  private later() { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 350); }
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.busy) { await this.busy; }
    const doc = this.view.state.doc;
    if (doc.eq(this.base) || !item(this.id)) return;
    this.busy = (async () => {
      const d = toDelta(doc);
      for (let tries = 0; tries < 5; tries++) {
        const local = tries ? toDelta(this.view.state.doc) : d, sent = tries ? this.view.state.doc : doc;
        const res = await send("text", { b: this.board, id: this.id, k: this.k, r: this.rev, d: local });
        if (res.ok) { this.rev = res.r; this.base = sent; this.store(local); return; }
        this.rebase(toDoc(res.d), res.r);
        if (this.view.state.doc.eq(this.base)) { this.store(res.d); return; }
      }
    })().catch((e) => emit("toast", e.message)).finally(() => { this.busy = null; });
    await this.busy;
    if (!this.dead && !this.view.state.doc.eq(this.base)) this.later();
  }
  private store(d: Delta) { const it = S.board.id === this.board && item(this.id); if (it) S.board.items.set(this.id, { ...it, [this.k]: { r: this.rev, d } }); }

  /** Un autre participant a modifié ce texte. */
  remote(t: { r: number; d: Delta }) {
    if (this.busy || t.r <= this.rev) return;
    this.rebase(toDoc(t.d), t.r);
    if (!this.view.state.doc.eq(this.base)) this.later();
  }
  private rebase(next: PMNode, rev: number) {
    const theirs = diff(this.base, next), mine = diff(this.base, this.view.state.doc);
    this.base = next; this.rev = rev;
    if (!theirs) return;
    let { from, to } = theirs;
    if (mine) { const m = new StepMap([mine.from, mine.to - mine.from, mine.size]); from = m.map(from, -1); to = Math.max(from, m.map(to, 1)); }
    const tr = this.view.state.tr;
    try { tr.replace(from, to, theirs.slice); tr.doc.check(); } catch { const all = this.view.state.tr; all.replace(0, all.doc.content.size, new Slice(Fragment.from(next.content), 0, 0)); return this.view.dispatch(all.setMeta("remote", true)); }
    this.view.dispatch(tr.setMeta("remote", true));
  }
  async close() {
    if (this.dead) return;
    this.dead = true;
    if (current === this) { current = null; emit("caret", null); }
    this.store(toDelta(this.view.state.doc));
    const done = this.flush();
    if (this.isEmpty) this.opt.empty?.();
    await done;
    this.view.destroy();
  }
}
export let current: Live | null = null;

const placeholder = (t: string) => new Plugin({ props: { decorations: (s) =>
  t && s.doc.childCount === 1 && !s.doc.firstChild!.content.size ? DecorationSet.create(s.doc, [Decoration.node(0, s.doc.firstChild!.nodeSize, { "data-ph": t })]) : null } });

/** « @ » propose les membres du projet. */
function mentions(live: Live) {
  let box: HTMLElement | null = null, at = 0, pick = 0, names: [string, string][] = [];
  const hide = () => { box?.remove(); box = null; };
  const choose = (v: EditorView, i: number) => {
    const [id, name] = names[i];
    v.dispatch(v.state.tr.replaceWith(at, v.state.selection.from, [schema.text("@" + name, [schema.marks.m.create({ v: id })]), schema.text(" ")]));
    hide(); v.focus();
  };
  return new Plugin({
    view: () => ({
      update(v) {
        const { $from, empty } = v.state.selection;
        const m = empty && /(?:^|\s)@([\p{L}\d-]*)$/u.exec($from.parent.textBetween(0, $from.parentOffset, undefined, " "));
        if (!m || !v.hasFocus()) return hide();
        at = $from.pos - m[1].length - 1;
        names = present().map(([id, x]) => [id, x.name || "Sans nom"] as [string, string]).filter(([, n]) => n.toLowerCase().includes(m[1].toLowerCase()));
        if (!names.length) return hide();
        pick = clamp(pick, 0, names.length - 1);
        if (!box) document.body.append((box = h("div.pop.menu.keep-edit")));
        box.replaceChildren(...names.map(([, n], i) => h("button", { class: i === pick ? "on" : "", onpointerdown: (e: Event) => { e.preventDefault(); choose(v, i); } }, n)));
        const c = v.coordsAtPos(at);
        box.style.left = c.left + "px"; box.style.top = c.bottom + 4 + "px";
      },
      destroy: hide,
    }),
    props: { handleKeyDown(v, e) {
      if (!box) return false;
      if (e.key === "ArrowDown") pick = (pick + 1) % names.length;
      else if (e.key === "ArrowUp") pick = (pick - 1 + names.length) % names.length;
      else if (e.key === "Enter" || e.key === "Tab") { choose(v, pick); return true; }
      else if (e.key === "Escape") { hide(); return true; } else return false;
      [...box.children].forEach((c, i) => c.classList.toggle("on", i === pick));
      return true;
    } },
  });
}
