// Fenêtres et panneaux : documents, images, croquis, recherche, corbeille, partage, réglages…
import { S, Item, item, kids, edit, set, on, emit, uid, plain, present, readOnly, orderAt, send, saveMe, saveSettings, topZ } from "./state";
import { h, plural, menu, modal, popover, toast, track, clamp, key, Entry, Kid } from "./dom";
import { icon, BOARD_ICONS, Icon } from "./icons";
import { build, avatar, face, COLORS, COLOR_NAMES, TYPE_NAMES, dueLabel, imageBox, strokes, rgb, hsl, size, field, youtube } from "./cards";
import { rpc, native, phone, page, saveCopy, openExternal, copyText, linkClaude, claudeCommand, fileUrl, reveal, restart, addFile, openFile } from "./api";
import { SITE, updateRow } from "./update";
import { openBrowser } from "./browser";
import { REPEATS } from "./repeat";
import { findActions } from "./actions";
import { chooseArchive, openNews, saveArchive } from "./versions";
import { backupSection } from "./sauvegarde";
import { Live, schema, setBlock, setMark, renderText } from "./editor";
import { toggleMark } from "prosemirror-commands";
import { surface, Stroke } from "./draw";
import { stage, cardPointer, cardDouble, toWorld, node, rect, stopEdit } from "./canvas";
import { exportImage, exportText } from "./snapshot";

export const fail = (e: any) => toast(e?.message ?? String(e));
const swatches = (cur: string | undefined, pick: (c: string | null) => void, none = "Par défaut") =>
  h("div.swatches", null, h("button.dot.none" + (cur ? "" : ".on"), { title: none, "aria-label": none, onclick: () => pick(null) }), COLORS.map((c) => h("button.dot" + (cur === c ? ".on" : ""), { title: COLOR_NAMES[c], "aria-label": COLOR_NAMES[c], style: { "--c": `var(--dot-${c})` }, onclick: () => pick(c) })));
export const colorPop = (a: DOMRect, cur: string | undefined, pick: (c: string | null) => void, more?: Node) => { const close = popover(a, h("div.pad", null, swatches(cur, (c) => { close(); pick(c); }), more), { side: "right" }); };

// --- Barre de mise en forme du texte ---------------------------------------------------
export function textBar(live: Live) {
  const st = live.view.state, b = st.selection.$from.parent.attrs, has = (m: string) => (st.selection.empty ? (st.storedMarks ?? st.selection.$from.marks()).some((x) => x.type.name === m) : st.doc.rangeHasMark(st.selection.from, st.selection.to, schema.marks[m]));
  const btn = (ic: Icon, title: string, on: boolean, run: (e: MouseEvent) => void) => h("button", { title, "aria-pressed": String(on), class: on ? "on" : "", onpointerdown: (e: Event) => e.preventDefault(), onclick: run }, icon(ic, 17));
  const mark = (m: string) => () => live.run(toggleMark(schema.marks[m])), blk = (a: any) => () => live.run(setBlock(a));
  const styles: [string, string][] = [["p", "Texte"], ["h1", "Grand titre"], ["h2", "Titre"], ["small", "Petit texte"], ["quote", "Citation"], ["code", "Bloc de code"]];
  return h("div.textbar.keep-edit", { role: "toolbar", "aria-label": "Mise en forme" },
    h("button.style", { onpointerdown: (e: Event) => e.preventDefault(), onclick: (e: MouseEvent) => { const m = menu((e.currentTarget as HTMLElement).getBoundingClientRect(), styles.map(([k, n]) => ({ label: n, on: b.k === k, run: () => live.run(setBlock({ k })) }))); void m; document.querySelector(".pop:last-of-type")?.classList.add("keep-edit"); } }, styles.find(([k]) => k === b.k)?.[1] ?? "Liste", icon("down", 13)),
    btn("bold", "Gras", has("b"), mark("b")), btn("italic", "Italique", has("i"), mark("i")), btn("underline", "Souligné", has("u"), mark("u")), btn("strike", "Barré", has("s"), mark("s")), btn("code", "Code", has("c"), mark("c")), h("i.sep"),
    btn("ul", "Liste à puces", b.k === "ul", blk({ k: "ul" })), btn("ol", "Liste numérotée", b.k === "ol", blk({ k: "ol" })), btn("todo", "Cases à cocher", b.k === "check", blk({ k: "check" })), btn("center", "Centrer", b.al === "center", blk({ al: "center" })), h("i.sep"),
    btn("color", "Couleur du texte", has("col"), (e) => inkPop(e, live, "col")), btn("hl", "Surligner", has("hl"), (e) => inkPop(e, live, "hl")), btn("link", "Lien", has("a"), () => emit("link-prompt", live)),
    live.k === "text" && item(live.id)?.type !== "msg" ? btn("comment", "Commenter la sélection", has("cm"), () => inlineComment(live)) : null);
}
function inkPop(e: MouseEvent, live: Live, m: string) {
  colorPop((e.currentTarget as HTMLElement).getBoundingClientRect(), undefined, (c) => live.run(setMark(m, c)));
  document.querySelector(".pop:last-of-type")?.classList.add("keep-edit");
}
on("link-prompt", (live: Live) => {
  const v = live.view, { from, to, $from } = v.state.selection, cur = $from.marks().concat(v.state.doc.nodeAt(from)?.marks ?? []).find((m) => m.type.name === "a")?.attrs.v ?? "", c = v.coordsAtPos(from);
  const i = h<HTMLInputElement>("input.field.big", { value: cur, placeholder: "https://…" });
  const close = popover({ x: c.left, y: c.bottom }, h("form.pad.row.keep-edit", { onsubmit: (e: Event) => {
    e.preventDefault(); let u = i.value.trim(); if (u && !/^(https?|mailto):/i.test(u)) u = "https://" + u; close();
    if (from === to && u) v.dispatch(v.state.tr.insert(from, schema.text(u, [schema.marks.a.create({ v: u })]))); else live.run((s, d) => { d?.(u ? s.tr.addMark(from, to, schema.marks.a.create({ v: u })) : s.tr.removeMark(from, to, schema.marks.a)); return true; });
    v.focus();
  } }, i, h("button.primary", null, "Appliquer")));
  i.focus(); i.select();
});

// --- Commentaires --------------------------------------------------------------------------
async function inlineComment(live: Live) {
  if (live.view.state.selection.empty) return toast("Sélectionne d'abord le passage à commenter.");
  const id = uid(), on_ = live.id;
  live.run(setMark("cm", id)); await live.flush();
  edit([{ o: "new", id, v: { type: "comment", on: on_ } }]);
  await stopEdit(); openComment(id, node(on_)!, true);
}
export function openComment(id: string, anchor: HTMLElement, fresh = false) {
  const draw = () => { box.replaceChildren(...(item(id) ? [build(id)] : [])); };
  const box = h("div.thread");
  const close = popover(anchor.getBoundingClientRect(), h("div.keep-edit", null, box, h("div.row.pad.end", null, h("button.quiet", { onclick: () => { close(); edit(set(id, { del: Date.now(), delBy: S.me.id })); } }, "Résoudre et retirer"))), { side: "right", onclose: () => { off = true; if (item(id) && !kids(id).length) edit([{ o: "del", id }]); } });
  let off = false;
  on("items", () => { if (!off && !box.querySelector(".composer.live")) draw(); });
  draw();
  if (fresh || !kids(id).length) (box.querySelector(".composer") as HTMLElement)?.click();
}
on("comment", (id: string, el: HTMLElement) => item(id) ? openComment(id, el) : 0);
on("compose", (id: string, el: HTMLElement) => {
  if (el.classList.contains("live")) return;
  el.classList.add("live"); el.textContent = "";
  // La saisie vit dans une carte temporaire locale, écrite seulement à l'envoi.
  const area = h("div.draft"), tmp = "draft:" + id;
  S.board.items.set(tmp, { type: "msg", in: "draft", text: { r: 0, d: [] } });
  const l = new Live(area, tmp, "text", { placeholder: "Écris un commentaire, @ pour mentionner", modEnter: () => submit(), escape: () => stop() });
  l.flush = async () => {};
  const stop = () => { l.close(); S.board.items.delete(tmp); el.classList.remove("live"); el.replaceChildren("Écrire un commentaire…"); };
  const submit = async () => {
    if (l.isEmpty) return stop();
    const { toDelta } = await import("./editor"), d = toDelta(l.view.state.doc);
    stop(); edit([{ o: "new", id: uid(), v: { type: "msg", in: id, o: orderAt(id, 1e9), by: S.me.id, at: Date.now(), text: { r: 0, d } } }]);
  };
  el.append(area, h("div.row.end", null, h("button.quiet", { onclick: (e: Event) => { e.stopPropagation(); stop(); } }, "Annuler"), h("button.primary", { onclick: (e: Event) => { e.stopPropagation(); submit(); } }, "Envoyer")));
  l.focus();
});

// --- Document -------------------------------------------------------------------------------
export function openDoc(id: string) {
  const v = item(id)!, area = h("div.docbody"), bar = h("div.docbar"), count = h("small");
  const show = () => { const n = (l?.view.state.doc.textBetween(0, l.view.state.doc.content.size, " ") ?? plain(v.text)).split(/\s+/).filter(Boolean).length; count.textContent = plural(n, "% mot", "% mots"); };
  let l: Live | null = null;
  const ex = (e: MouseEvent) => menu((e.currentTarget as HTMLElement).getBoundingClientRect(), ([["pdf", "PDF"], ["docx", "Word"], ["md", "Markdown"], ["txt", "Texte brut"]] as const).map(([f, n]) => ({ label: n, run: async () => { await l?.flush(); f === "pdf" ? printDoc(item(id)!) : done(exportText(f, id)); } })));
  const m = modal("doc", [h("header", null, field(v.title ?? "", "Titre du document", (t) => edit(set(id, { title: t })), "doctitle"), count, page ? null : h("button.quiet", { title: "Exporter", onclick: ex }, icon("export")), h("button.quiet", { title: "Fermer", onclick: () => m.close() }, icon("x"))), bar, h("div.docscroll", null, area)], () => { off = true; l?.close(); emit("items", [id], false); });
  let off = false;
  if (readOnly()) area.append(renderText(v.text?.d ?? [])); else {
    l = new Live(area, id, "text", { placeholder: "Commence à écrire…", escape: () => m.close(), onsize: () => show() });
    const caret = (c: Live | null) => { if (!off && c === l && l) bar.replaceChildren(textBar(l)); };
    on("caret", caret); caret(l); l.focus("end");
    on("items", (ids: string[]) => { if (!off && ids.includes(id) && item(id)) l!.remote(item(id)!.text); });
  }
  show();
}
function printDoc(v: Item) {
  const p = h("div.print", null, h("h1", null, v.title || "Document"), renderText(v.text?.d ?? []));
  document.body.append(p); document.body.classList.add("printing");
  const end = () => { p.remove(); document.body.classList.remove("printing"); };
  // Dans l'application, la fenêtre d'impression relit la page tant qu'elle est ouverte : le document reste
  // en place jusqu'au premier geste qui suit sa fermeture.
  const T = (window as any).__TAURI__;
  if (!T) { addEventListener("afterprint", end, { once: true }); return print(); }
  const next = () => { removeEventListener("pointerdown", next, true); removeEventListener("keydown", next, true); end(); };
  T.core.invoke("print").catch(fail).finally(() => { addEventListener("pointerdown", next, true); addEventListener("keydown", next, true); });
}

// --- Dessin -----------------------------------------------------------------------------------
const strokesOf = (v: Item): Record<string, Stroke> => Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith("s:")));
const saveStrokes = (id: string, list: Record<string, Stroke>, more: Item = {}) => { if (!item(id)) return; const old = strokesOf(item(id)!), kv: Item = {}; for (const k in old) if (!list[k]) kv[k] = null; for (const k in list) if (!old[k]) kv[k] = list[k]; Object.assign(kv, more); if (Object.keys(kv).length) edit(set(id, kv)); };
/** Le dessin modifié est en cours d'enregistrement : à attendre avant de changer de tableau. */
let saving: Promise<void> = Promise.resolve();
export const drawn = () => saving;
const inside = (el: HTMLElement, w: number, hh: number) => (e: PointerEvent): [number, number] => { const r = el.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * w, ((e.clientY - r.top) / r.height) * hh]; };
export function openSketch(id: string) {
  const v = item(id)!, w = v.sw ?? 1000, hh = v.sh ?? 700, sheet = h("div.sheet.big", { style: { "aspect-ratio": `${w} / ${hh}` } }), bar = h("div.drawbar");
  const m = modal("sketch", [sheet, bar], () => { s.stop(); saveStrokes(id, s.list); });
  const s = surface(sheet, { box: () => ({ w, h: hh }), scale: () => w / sheet.clientWidth, strokes: strokesOf(v), bar, done: () => m.close(), point: inside(sheet, w, hh) });
}
export function drawOnBoard() {
  if (readOnly()) return;
  const bar = h("div.drawbar.float"); stage.append(bar); stage.classList.add("drawingmode");
  const veil = h("div.drawveil"); stage.append(veil);
  const s = surface(veil, { box: () => ({ w: stage.clientWidth / S.view.z, h: stage.clientHeight / S.view.z }), scale: () => 1 / S.view.z, strokes: {}, bar, done: () => stop(), point: (e) => { const p = toWorld(e.clientX, e.clientY), o = toWorld(stage.getBoundingClientRect().left, stage.getBoundingClientRect().top); return [p.x - o.x, p.y - o.y]; } });
  veil.addEventListener("wheel", (e) => e.stopPropagation());
  const stop = () => {
    s.stop(); bar.remove(); veil.remove(); stage.classList.remove("drawingmode");
    const list = Object.entries(s.list); if (!list.length) return;
    const o = toWorld(stage.getBoundingClientRect().left, stage.getBoundingClientRect().top), pts = list.flatMap(([, t]) => t.p.split(";").map((p) => p.split(",").map((n) => +n / 10))), pad = Math.max(...list.map(([, t]) => t.w));
    const x = Math.min(...pts.map((p) => p[0])) - pad, y = Math.min(...pts.map((p) => p[1])) - pad, w = Math.max(...pts.map((p) => p[0])) + pad - x, hh = Math.max(...pts.map((p) => p[1])) + pad - y;
    const v: Item = { type: "ink", x: Math.round(o.x + x), y: Math.round(o.y + y), w: Math.round(w), sw: w, sh: hh, z: topZ() };
    for (const [k, t] of list) v[k] = { ...t, p: t.p.split(";").map((p) => { const [a, b, c] = p.split(","); return `${Math.round(+a - x * 10)},${Math.round(+b - y * 10)},${c}`; }).join(";") };
    edit([{ o: "new", id: uid(), v }]);
  };
}

// --- Image ----------------------------------------------------------------------------------------
export function openImage(start: string) {
  let id = start;
  const all = [...S.board.items].filter(([, v]) => v.type === "image" && !v.del && v.in !== "unsorted").sort((a, b) => (a[1].y ?? 0) - (b[1].y ?? 0) || (a[1].x ?? 0) - (b[1].x ?? 0)).map(([i]) => i);
  const view = h("div.shot"), bar = h("div.drawbar");
  let quit: (() => void) | null = null;
  const m = modal("image", [view, bar], () => { quit?.(); removeEventListener("keydown", keys); });
  const show = () => {
    const v = item(id); if (!v) return m.close();
    quit = null;
    const rot = (v.rot ?? 0) % 180 !== 0, c = v.crop ?? { w: 1, h: 1 }, r = ((rot ? v.nh : v.nw) * c.w) / ((rot ? v.nw : v.nh) * c.h) || 1.5;
    const w = Math.min(innerWidth - 80, (innerHeight - 150) * r), box = imageBox(v, w); box.style.width = w + "px"; view.replaceChildren(box);
    const b = (ic: Icon, t: string, run: () => void) => h("button.txt", { onclick: run }, icon(ic, 17), t), ro = readOnly();
    bar.replaceChildren(...[!ro && b("draw", "Dessiner", draw), !ro && b("crop", "Recadrer", crop), !ro && b("rotate", "Pivoter", () => { edit(set(id, { rot: ((v.rot ?? 0) + 90) % 360 || null, crop: v.crop ? { x: 1 - v.crop.y - v.crop.h, y: v.crop.x, w: v.crop.h, h: v.crop.w } : null })); show(); }), !phone && b("external", "Ouvrir l'original", () => openFile(v.file, v.name || "image.png")), b("export", "Télécharger", () => done(saveCopy(v.file, v.name || "image.png"))), h("i.sep"), all.length > 1 && b("back", "", () => step(-1)), all.length > 1 && b("next", "", () => step(1)), b("x", "Fermer", () => m.close())].filter(Boolean) as Node[]);
  };
  const step = (d: number) => { quit?.(); id = all[(all.indexOf(id) + d + all.length) % all.length]; show(); };
  const keys = (e: KeyboardEvent) => { if (quit) return; if (e.key === "ArrowLeft") step(-1); else if (e.key === "ArrowRight") step(1); };
  addEventListener("keydown", keys);
  const draw = () => {
    const v = item(id)!, full = view.querySelector<HTMLElement>(".full")!, odd = (v.rot ?? 0) % 180 !== 0, w = 1000, hh = (1000 * (odd ? v.nw : v.nh)) / (odd ? v.nh : v.nw) || 700;
    full.querySelector(".strokes")?.remove();
    const s = surface(full, { box: () => ({ w, h: hh }), scale: () => w / full.clientWidth, strokes: strokesOf(v), bar, done: () => { quit?.(); saving.then(() => { if (view.isConnected && !quit) show(); }); }, point: inside(full, w, hh) });
    let open = true;
    if (v.mime === "image/svg+xml") rpc("drawing", { hash: v.file }).then((t) => { if (open) s.picture(full.querySelector("img")!, t); }).catch(() => {});
    quit = () => {
      quit = null; open = false;
      const which = id, rest = s.rest(); s.stop();
      if (!rest) return saveStrokes(which, s.list);
      // Traits et dessin partent ensemble : un seul « Annuler » rend les deux.
      saving = send("drawing_save", { svg: rest }).then((f) => {
        const same = item(which)?.file === v.file;
        saveStrokes(which, s.list, same ? f : {});
        if (!same && item(which)) toast("Ce dessin a changé entre-temps : tes effacements n'ont pas été gardés.");
      }).catch((e) => { saveStrokes(which, s.list); fail(e); });
    };
  };
  const crop = () => {
    const v = item(id)!, clean = { ...v, crop: null }, odd = (v.rot ?? 0) % 180 !== 0, r = (odd ? v.nh : v.nw) / (odd ? v.nw : v.nh) || 1.5, w = Math.min(innerWidth - 80, (innerHeight - 150) * r), box = imageBox(clean, w); box.style.width = w + "px";
    const c = { ...(v.crop ?? { x: 0, y: 0, w: 1, h: 1 }) }, frame = h("div.cropper", null, ...["nw", "ne", "sw", "se"].map((k) => h("i." + k, { "data-k": k }))); box.append(frame); view.replaceChildren(box);
    const put = () => Object.assign(frame.style, { left: c.x * 100 + "%", top: c.y * 100 + "%", width: c.w * 100 + "%", height: c.h * 100 + "%" }); put();
    frame.addEventListener("pointerdown", (e) => {
      e.preventDefault(); const k = (e.target as HTMLElement).dataset.k, o = { ...c }, R = box.getBoundingClientRect();
      track(e, (p) => {
        const dx = (p.clientX - e.clientX) / R.width, dy = (p.clientY - e.clientY) / R.height;
        if (!k) { c.x = clamp(o.x + dx, 0, 1 - o.w); c.y = clamp(o.y + dy, 0, 1 - o.h); } else {
          if (k.includes("w")) { c.x = clamp(o.x + dx, 0, o.x + o.w - 0.05); c.w = o.x + o.w - c.x; } else c.w = clamp(o.w + dx, 0.05, 1 - o.x);
          if (k.includes("n")) { c.y = clamp(o.y + dy, 0, o.y + o.h - 0.05); c.h = o.y + o.h - c.y; } else c.h = clamp(o.h + dy, 0.05, 1 - o.y);
        } put();
      }, () => {});
    });
    const end = (save: any) => { quit = null; if (save !== undefined) edit(set(id, { crop: save })); show(); };
    quit = () => { quit = null; };
    bar.replaceChildren(h("button.txt", { onclick: () => end(undefined) }, "Annuler"), h("button.txt", { onclick: () => end(null) }, "Image entière"), h("button.primary", { onclick: () => end(c.w > 0.995 && c.h > 0.995 ? null : c) }, "Recadrer"));
  };
  show();
}

// --- Couleur ----------------------------------------------------------------------------------------
export function pickColor(id: string, anchor: DOMRect) {
  const toHex = (a: number, s: number, l: number) => { s /= 100; l /= 100; const f = (n: number) => { const k = (n + a / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0"); }; return "#" + f(0) + f(8) + f(4); };
  let hex: string = item(id)!.hex, [a, s, l] = hsl(hex);
  const first = hex, prev = h("div.cprev"), txt = h<HTMLInputElement>("input.field.big", { value: hex.toUpperCase(), onchange: () => { const m = /^#?([\da-f]{6}|[\da-f]{3})$/i.exec(txt.value.trim()); if (m) { hex = "#" + (m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1]).toLowerCase(); [a, s, l] = hsl(hex); sync(false); } } });
  const slide = (label: string, max: number, get: () => number, put: (n: number) => void) => { const i = h<HTMLInputElement>("input", { type: "range", min: "0", max: String(max), value: String(get()), "aria-label": label, oninput: () => { put(+i.value); hex = toHex(a, s, l); sync(true); } }); return h("label.slide", null, h("span", null, label), i); };
  const S1 = slide("Teinte", 360, () => a, (n) => (a = n)), S2 = slide("Saturation", 100, () => s, (n) => (s = n)), S3 = slide("Lumière", 100, () => l, (n) => (l = n));
  const sync = (from: boolean) => { prev.style.background = hex; if (document.activeElement !== txt || from) txt.value = hex.toUpperCase(); if (!from) [S1, S2, S3].forEach((x, i) => ((x.lastChild as HTMLInputElement).value = String([a, s, l][i]))); };
  const ED = (window as any).EyeDropper;
  popover(anchor, h("div.pad.cpick", null, prev, S1, S2, S3, h("div.row", null, txt, h("button.quiet", { title: "Prélever une couleur dans une image du tableau", onclick: async () => { if (ED) { try { hex = (await new ED().open()).sRGBHex; [a, s, l] = hsl(hex); sync(false); } catch {} } else dropper((c) => edit(set(id, { hex: c }))); } }, icon("pipette")))), { side: "right", onclose: () => { if (hex !== first && item(id)) edit(set(id, { hex })); } });
  sync(false);
}
/** Pipette pour WebKit : lit le pixel de l'image cliquée. */
function dropper(got: (hex: string) => void) {
  toast("Clique sur une image pour prélever sa couleur."); document.body.classList.add("dropping");
  addEventListener("pointerdown", (e) => {
    e.preventDefault(); e.stopPropagation(); document.body.classList.remove("dropping");
    const img = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x instanceof HTMLImageElement) as HTMLImageElement | undefined; if (!img) return;
    const r = img.getBoundingClientRect(), c = document.createElement("canvas"); c.width = c.height = 1;
    const x = c.getContext("2d")!; x.drawImage(img, ((e.clientX - r.left) / r.width) * img.naturalWidth, ((e.clientY - r.top) / r.height) * img.naturalHeight, 1, 1, 0, 0, 1, 1);
    got("#" + [...x.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n.toString(16).padStart(2, "0")).join(""));
  }, { capture: true, once: true });
}
/** Couleur dominante des images du tableau, pour proposer une teinte assortie. */
export function suggestColor() {
  const used = new Set([...S.board.items.values()].filter((v) => v.type === "swatch" && !v.del).map((v) => v.hex)), count = new Map<string, number>(), c = document.createElement("canvas"); c.width = c.height = 24;
  const x = c.getContext("2d", { willReadFrequently: true })!;
  for (const img of [...stage.querySelectorAll<HTMLImageElement>(".picture img")].slice(0, 8)) if (img.complete && img.naturalWidth) try {
    x.drawImage(img, 0, 0, 24, 24); const d = x.getImageData(0, 0, 24, 24).data;
    for (let i = 0; i < d.length; i += 4) { const hx = "#" + [d[i], d[i + 1], d[i + 2]].map((n) => Math.min(255, Math.round(n / 24) * 24).toString(16).padStart(2, "0")).join(""), [, s, l] = hsl(hx); if (l > 12 && l < 92) count.set(hx, (count.get(hx) ?? 0) + 0.3 + s / 60); }
  } catch {}
  const far = (a: string) => [...used].every((b) => { const p = rgb(a), q = rgb(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 60; });
  return [...count].sort((a, b) => b[1] - a[1]).map(([k]) => k).find(far) ?? ["#0f6b5c", "#e2a93b", "#c8553d", "#3b5b92", "#7c5295", "#d8a7b1", "#88a47c"].find(far) ?? "#0f6b5c";
}

// --- Date, assignation, étiquettes, réactions -------------------------------------------------------------
export function duePop(ids: string[], a: DOMRect) {
  const v = item(ids[0])!, d = v.due ? new Date(v.due) : null, p = (n: number) => String(n).padStart(2, "0");
  const day = h<HTMLInputElement>("input", { type: "date", value: d ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` : "" }), hour = h<HTMLInputElement>("input", { type: "time", value: d && (d.getHours() || d.getMinutes()) ? `${p(d.getHours())}:${p(d.getMinutes())}` : "" });
  const re = h<HTMLSelectElement>("select", null, ...([["", "Pas de rappel"], ["0", "À l'échéance"], ["10", "10 minutes avant"], ["60", "1 heure avant"], ["1440", "La veille"], ["10080", "Une semaine avant"]] as const).map(([k, n]) => h("option", { value: k }, n)));
  const rep = h<HTMLSelectElement>("select", { "aria-label": "Répéter" }, ...REPEATS.map(([k, n]) => h("option", { value: k }, n))); rep.value = v.rep ?? "";
  const tasks = ids.every((i) => item(i)?.type === "task");
  if (v.remind) re.value = String(Math.round((base(v.due) - v.remind) / 60000));
  function base(t: number) { const x = new Date(t); if (!x.getHours() && !x.getMinutes()) x.setHours(9); return +x; }
  const quick = (n: number) => { const x = new Date(); x.setDate(x.getDate() + n); day.value = `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`; };
  const close = popover(a, h("div.pad.form", null, h("div.row", null, h("button.quiet", { onclick: () => quick(0) }, "Aujourd'hui"), h("button.quiet", { onclick: () => quick(1) }, "Demain"), h("button.quiet", { onclick: () => quick(7) }, "Dans 7 jours")), h("label", null, "Date", day), h("label", null, "Heure", hour), h("label", null, "Rappel", re), tasks ? h("label", null, "Répéter", rep) : null,
    h("div.row.end", null, v.due ? h("button.quiet", { onclick: () => { close(); edit(ids.flatMap((i) => set(i, { due: null, remind: null, rep: null }))); } }, "Retirer") : null, h("button.primary", { onclick: () => { if (!day.value) return; const t = +new Date(`${day.value}T${hour.value || "00:00"}`); close(); edit(ids.flatMap((i) => set(i, { due: t, remind: re.value ? base(t) - +re.value * 60000 : null, ...(tasks ? { rep: rep.value || null } : {}) }))); } }, "Enregistrer"))), { side: "right" });
}
export function assignPop(ids: string[], a: DOMRect) {
  const cur = item(ids[0])!.who, l = present();
  menu(a, [...l.map(([id, m]) => ({ icon: avatar(id), label: (m.name || "Sans nom") + (id === S.me.id ? " (moi)" : ""), on: cur === id, run: () => edit(ids.flatMap((i) => set(i, { who: cur === id ? null : id }))) })), "-" as const, { icon: icon("assign", 16), label: "Inviter quelqu'un…", run: () => openShare() }], { side: "right" });
}
export function labelPop(ids: string[], a: DOMRect) {
  const q = h<HTMLInputElement>("input.field.big", { placeholder: "Chercher ou créer une étiquette", oninput: () => draw(), onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter") { const m = match(); m.length ? toggle(m[0]) : make(); } } }), list = h("div.lablist");
  const known = () => { const m = new Map(S.labels.map((l) => [l.id, l])); for (const v of S.board.items.values()) for (const [k, l] of Object.entries(v)) if (k.startsWith("l:") && !m.has(k.slice(2))) m.set(k.slice(2), { id: k.slice(2), name: l.n, color: l.c }); return [...m.values()]; };
  const match = () => known().filter((l) => l.name.toLowerCase().includes(q.value.trim().toLowerCase())), has = (l: any) => ids.every((i) => item(i)?.["l:" + l.id]);
  const toggle = (l: any) => { const off = has(l); edit(ids.flatMap((i) => set(i, { ["l:" + l.id]: off ? null : { n: l.name, c: l.color } }))); draw(); };
  const make = async () => { const n = q.value.trim(); if (!n) return; const color = COLORS[(S.labels.length * 3) % 10], r = await rpc("label", { name: n, color }); S.labels = r.labels; q.value = ""; toggle({ id: r.id, name: n, color }); };
  const save = async (l: any, kv: any) => { const n = { ...l, ...kv }; S.labels = (await rpc("label", n)).labels; draw(); };
  const draw = () => list.replaceChildren(...match().map((l) => h("div.labrow", null, h("button", { class: has(l) ? "on" : "", "aria-pressed": String(has(l)), onclick: () => toggle(l) }, h("span.label", { style: { "--c": `var(--dot-${l.color})` } }, l.name), has(l) ? icon("check", 14) : null), h("button.quiet", { title: "Modifier l'étiquette", onclick: () => list.replaceChildren(h("div.form", null, field(l.name, "Nom", (t) => t && save(l, { name: t }), "big"), swatches(l.color, (c) => save(l, { color: c ?? "gris" }), "Gris"), h("button.quiet", { onclick: () => { close(); emit("search", { label: l }); } }, "Voir toutes les cartes"), h("button.quiet.danger", { onclick: () => save(l, { name: null }) }, "Supprimer partout"), h("button.quiet", { onclick: draw }, "Retour"))) }, icon("more", 15)))), ...(q.value.trim() && !match().some((l) => l.name.toLowerCase() === q.value.trim().toLowerCase()) ? [h("button.create", { onclick: make }, icon("plus", 14), `Créer « ${q.value.trim()} »`)] : []));
  const close = popover(a, h("div.pad.labels-pop", null, q, list), { side: "right" }); draw(); q.focus();
}
const EMOJI = [..."👍❤️😍🎉🔥👏😂🤔👀✅❌⭐💡🙏😮😢🚀💯✨🎨"].reduce((l: string[], c) => { if (c === "\ufe0f") l[l.length - 1] += c; else l.push(c); return l; }, []);
export function reactPop(a: DOMRect, pick: (e: string) => void) { const close = popover(a, h("div.pad.emojis", null, EMOJI.map((e) => h("button", { onclick: () => { close(); pick(e); } }, e))), { side: "right" }); }
export function boardStyle(ref: string, a: DOMRect) {
  const i = S.board.infos[ref] ?? S.board.meta, put = (k: string, v: any) => { edit([{ b: ref, o: "meta", k, v }]); };
  popover(a, h("div.pad", null, swatches(i.color, (c) => put("color", c), "Bleu"), h("div.icons", null, BOARD_ICONS.map((n) => h("button", { class: (i.icon ?? "board") === n ? "on" : "", "aria-label": n, onclick: (e: MouseEvent) => { (e.currentTarget as HTMLElement).parentElement!.querySelector(".on")?.classList.remove("on"); (e.currentTarget as HTMLElement).classList.add("on"); put("icon", n); } }, icon(n, 20))))), { side: "right" });
}

// --- Recherche ---------------------------------------------------------------------------------------------
export function openSearch(start: { label?: any } = {}) {
  let asked = 0, ready = true, here = false, sort = "viewed", label = start.label, pickAt = 0, timer: any;
  const q = h<HTMLInputElement>("input.q", { placeholder: "Un tableau, une carte ou une action", "aria-label": "Rechercher" }), out = h("div.results"), opts = h("div.row.opts");
  const m = modal("search", [h("div.row.qrow", null, icon("search"), q), opts, out]);
  const go = async () => {
    const turn = ++asked, bare = !q.value.trim() && !label && !here, stars: string[] = S.settings.favs ?? [], favs = bare && stars.length ? await rpc("cards_of", { ids: stars }) : [];
    const r = await rpc("search", { q: q.value, board: here ? S.board.id : "", label: label?.id ?? "", sort });
    opts.replaceChildren(...[label ? h("button.on", { onclick: () => { label = null; go(); } }, "Étiquette : " + label.name, icon("x", 12)) : null, h("button", { class: here ? "on" : "", onclick: () => { here = !here; go(); } }, "Ce tableau seulement"), h("button", { onclick: () => { sort = sort === "viewed" ? "modified" : "viewed"; go(); } }, sort === "viewed" ? "Vus récemment d'abord" : "Modifiés récemment d'abord")].filter(Boolean) as Node[]);
    const rows: HTMLElement[] = [];
    const row = (ic: Node, a: string, b: string, run: () => void) => { const el = h("button.res", { onclick: () => { m.close(); run(); } }, ic, h("span", null, h("b", null, a), h("small", null, b))); rows.push(el); return el; };
    if (turn !== asked) return;
    const tile = (b: any) => row(h("span.mini", { "data-color": b.color ?? "bleu" }, icon((b.icon ?? "board") as Icon, 16)), b.title || "Sans titre", b.tpl ? "Modèle" : "Tableau", () => emit("open", b.id));
    const top = favs.map(tile), boards = here ? [] : r.boards.filter((b: any) => !favs.some((f: any) => f.id === b.id)).map(tile);
    const items = r.items.map((i: any) => row(icon((({ msg: "comment", ink: "draw", task: "todo", board: "shortcut" } as any)[i.type] ?? i.type) as Icon, 16), i.body.split("\n")[0] || TYPE_NAMES[i.type], `${TYPE_NAMES[i.type] ?? "Carte"} dans ${i.title || "Sans titre"}`, () => emit("open", i.b, i.item)));
    const acts = label || here ? [] : findActions(q.value).map((a) => { const el = row(icon(a.icon, 16), a.label, "", a.run); el.append(a.key ? h("kbd", null, key(a.key)) : ""); return el; });
    out.replaceChildren(...(top.length ? [h("h4", null, "Favoris"), ...top] : []), ...(boards.length ? [h("h4", null, q.value ? "Tableaux" : "Récents"), ...boards] : []), ...(items.length ? [h("h4", null, "Cartes"), ...items] : []), ...(acts.length ? [h("h4", null, "Actions"), ...acts] : []), ...(rows.length ? [] : [h("p.empty", null, "Aucun résultat. Essaie un autre mot, ou un début de mot.")]));
    pickAt = 0; ready = true; rows[0]?.classList.add("on");
  };
  q.oninput = () => { ready = false; clearTimeout(timer); timer = setTimeout(go, 70); };
  q.onkeydown = async (e) => {
    // Entrée juste après la frappe : on attend la réponse à ce qui est écrit, pas la liste précédente.
    if (e.key === "Enter" && !ready) { clearTimeout(timer); await go(); }
    const l = [...out.querySelectorAll<HTMLElement>(".res")]; if (e.key === "Enter") return l[pickAt]?.click(); if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return; e.preventDefault(); l[pickAt]?.classList.remove("on"); pickAt = clamp(pickAt + (e.key === "ArrowDown" ? 1 : -1), 0, l.length - 1); l[pickAt]?.classList.add("on"); l[pickAt]?.scrollIntoView({ block: "nearest" }); };
  q.focus(); go();
}
on("search", (x: any) => openSearch(x));

// --- Panneau latéral : à trier et corbeille -------------------------------------------------------------------
export const side = h("aside.side", { hidden: true });
let mode: "" | "unsorted" | "trash" = "";
export const sideMode = () => mode;
export function openSide(m: typeof mode) { mode = mode === m ? "" : m; side.hidden = !mode; renderSide(); emit("chrome"); }
/** Ouvre ce panneau, sans le refermer s'il l'est déjà. */
export const showSide = (m: "unsorted" | "trash") => { if (mode !== m) openSide(m); };
let bin: "me" | "others" = "me";
export function renderSide() {
  if (!mode) return side.replaceChildren();
  const top = side.querySelector(".slot")?.parentElement?.scrollTop ?? 0;
  if (mode === "unsorted") {
    const l = kids("unsorted");
    side.dataset.drop = "unsorted";
    side.replaceChildren(h("header", null, h("b", null, "À trier"), h("small", null, String(l.length)), h("button.quiet", { title: "Fermer", onclick: () => openSide("") }, icon("x"))), h("div.scroll", null, h("div.slot", { "data-slot": "unsorted" }, l.map((i) => { const e = build(i); if (S.sel.has(i)) e.classList.add("sel"); return e; })), l.length ? null : h("p.empty", null, "Dépose ici ce que tu rangeras plus tard. Les cartes envoyées depuis un autre tableau arrivent ici.")));
  } else {
    delete side.dataset.drop;
    const l = [...S.board.items].filter(([, v]) => v.del && (bin === "me") === (v.delBy === S.me.id || !v.delBy)).sort((a, b) => b[1].del - a[1].del);
    side.replaceChildren(h("header", null, h("b", null, "Corbeille"), h("button.quiet", { title: "Fermer", onclick: () => openSide("") }, icon("x"))), h("div.tabs", null, ([["me", "Supprimé par moi"], ["others", "Par les autres"]] as const).map(([k, n]) => h("button", { class: bin === k ? "on" : "", onclick: () => { bin = k; renderSide(); } }, n))),
      h("div.scroll", null, l.length ? null : h("p.empty", null, "Rien ici. Ce que tu supprimes reste récupérable pendant 90 jours."), l.map(([id, v]) => h("div.binrow", null, h("span", null, h("b", null, name(v)), h("small", null, `${TYPE_NAMES[v.type]}, ${dueLabel(v.del).toLowerCase()}`)), readOnly() ? null : h("button.quiet", { onclick: () => restore([id]) }, "Restaurer")))),
      l.length && !readOnly() ? h("footer", null, h("button.quiet.danger", { onclick: () => { const m = modal("confirm", [h("h3", null, "Vider la corbeille de ce tableau ?"), h("p", null, "Tout ce qu'elle contient sera supprimé définitivement, y compris ce que les autres ont supprimé. Les versions gardées du tableau peuvent encore le contenir : elles s'effacent dans Réglages, Versions de ce tableau."), h("div.row.end", null, h("button.quiet", { onclick: () => m.close() }, "Annuler"), h("button.primary.danger", { onclick: () => { m.close(); send("empty_trash", { b: S.board.id }).catch(fail); } }, "Vider"))]); } }, "Vider la corbeille")) : "");
  }
  const s = side.querySelector(".scroll"); if (s) s.scrollTop = top;
}
const name = (v: Item) => v.title || plain(v.text).split("\n")[0].slice(0, 80) || v.name || v.url || v.label || v.hex || (v.ref && S.board.infos[v.ref]?.title) || TYPE_NAMES[v.type];
export function restore(ids: string[]) {
  edit(ids.flatMap((i) => { const v = item(i)!, gone = (v.in && v.in !== "unsorted" && (!item(v.in) || item(v.in)!.del)) || (v.on && !item(v.on)); return set(i, { del: null, delBy: null, ...(gone ? (v.type === "task" ? { in: "unsorted", type: "note" } : { in: "unsorted", on: null }) : {}) }); }));
  renderSide(); if (ids[0]) setTimeout(() => emit("reveal", ids[0]), 50);
}
side.addEventListener("pointerdown", (e) => { if ((e.target as HTMLElement).closest(".card")) cardPointer(e); });
side.addEventListener("dblclick", (e) => { const c = (e.target as HTMLElement).closest<HTMLElement>(".card"); if (c) cardDouble(e, c); });
on("items", () => mode && !side.contains(document.activeElement) && renderSide());
on("unsorted-render", () => mode === "unsorted" && !side.contains(document.activeElement) && renderSide());
on("unsorted", (o: boolean) => { if (o && mode !== "unsorted") openSide("unsorted"); });

function unshare(project: string, done: () => void) {
  const m = modal("confirm", [h("h3", null, "Arrêter le partage ?"), h("p", null, "Le projet est effacé du serveur et les invitations ne marchent plus. Tu gardes tout sur ce Mac. Les autres gardent la copie déjà reçue, sans tes prochains changements."), h("div.row.end", null, h("button.quiet", { onclick: () => m.close() }, "Annuler"), h("button.primary.danger", { onclick: () => { m.close(); rpc("unshare", { project }).then(done, fail); } }, "Arrêter le partage"))]);
}
// --- Partage ------------------------------------------------------------------------------------------------------
export async function openShare() {
  const b = S.board.id, body = h("div.form"), web = h("div.form.web"), m = modal("share", [h("h3", null, "Partager ce tableau"), web, body], () => { web.dataset.off = ""; });
  if (S.board.role !== "reader") webLink(web, b);
  const show = async () => {
    const i = await rpc("share_info", { b });
    if (i.gone) return ended(body, i, m.close);
    if (i.page) return body.replaceChildren(h("p", null, "On t'a montré cette page avec un lien. Tu la vois en lecture seule, et elle se met à jour quand la personne qui te l'a envoyée la modifie."), h("div.row.end", null, h("button.quiet.danger", { onclick: async () => { await rpc("leave", { project: i.project }); m.close(); emit("open", b); } }, "Ne plus suivre cette page")));
    if (i.shared) {
      const copy = (link: string, t: string) => h("button.primary", { onclick: async () => { await copyText(invitation(SITE, link)); toast(t); } }, icon("copy", 15), "Copier l'invitation");
      const people = h("div.people"), row = (u: string, m: any, note: string, ...more: Kid[]) => h("div.row", { "data-u": u }, face(m, true), m.name || "Sans nom", note ? h("small", null, note) : null, ...more), me = () => row(S.me.id, i.members[S.me.id], "moi");
      people.append(me(), ...Object.entries<any>(i.members).filter(([u, x]) => u !== S.me.id && !x.out).map(([u, x]) => row(u, x, "")));
      const owner = i.role === "owner", cut = h("button.quiet", { disabled: true, onclick: () => revoke(body, i, all, null, show) }, "Annuler les invitations");
      let all: Person[] = [];
      // La liste complète, avec les personnes en lecture seule, vient du serveur.
      rpc("people", { project: i.project }).then((r) => {
        all = r.list;
        people.replaceChildren(me(), ...all.map((x) => row(x.u, x, x.role === "reader" ? "lecture seule" : "", owner && r.online ? h("button.quiet.danger", { onclick: () => revoke(body, i, all, x, show) }, "Retirer") : null)));
        if (r.online) cut.removeAttribute("disabled");
      }).catch(() => {});
      body.replaceChildren(h("h4", null, "Travailler à plusieurs"), h("p", null, `Projet « ${i.title || "Sans titre"} » et tous ses sous-tableaux, chiffrés de bout en bout.`),
        people,
        ...[i.editor && h("div.invite", null, h("span", null, h("b", null, "Peut modifier"), h("small", null, "Ajoute, déplace et commente.")), copy(i.editor, "Invitation copiée : colle-la dans un message")), i.reader && h("div.invite", null, h("span", null, h("b", null, "Lecture seule"), h("small", null, "Voit tout, sans rien changer.")), copy(i.reader, "Invitation en lecture seule copiée"))].filter(Boolean) as Node[],
        h("p.note", null, "L'invitation contient la clé du projet : envoie-la par un canal de confiance. Toute personne qui l'a peut ouvrir le projet, jusqu'à ce que tu retires quelqu'un ou annules les invitations."), h("div.row.end", null, owner ? cut : null, owner ? h("button.quiet.danger", { onclick: () => unshare(i.project, () => { m.close(); emit("open", b); }) }, "Arrêter le partage") : h("button.quiet.danger", { onclick: async () => { await rpc("leave", { project: i.project }); m.close(); emit("open", b); } }, "Arrêter sur ce Mac")));
    } else {
      const go = h("button.primary", { onclick: async () => { go.setAttribute("disabled", ""); go.textContent = "Création…"; try { await rpc("share", { b }); await show(); emit("reload"); } catch (e) { fail(e); show(); } } }, "Activer le partage");
      body.replaceChildren(h("h4", null, "Travailler à plusieurs"), h("p", null, "Invite des personnes qui ont CreaNote : vous modifiez ce tableau et ses sous-tableaux ensemble, en direct. Tout est chiffré sur ce Mac avant l'envoi."), h("div.row.end", null, go));
    }
  };
  if (!S.me.name && S.board.role === null) {
    body.replaceChildren(h("h4", null, "Travailler à plusieurs"), h("p", null, "Invite des personnes qui ont CreaNote à modifier ce tableau avec toi."), h("div.row.end", null, h("button.primary", { onclick: () => nameForm(body, show) }, "Activer le partage")));
  } else if (!S.me.name) nameForm(body, show); else show();
}
/** Lien à regarder dans un navigateur, sans rien installer. */
async function webLink(box: HTMLElement, b: string) {
  const title = () => h("h4", null, icon("globe", 15), "Montrer sur le web"), here = () => box.isConnected && box.dataset.off === undefined;
  const state = async () => { const i = await rpc("page_info", { b }); if (S.board.id === b && !!S.board.web !== i.on) { S.board.web = i.on; emit("chrome"); } return i; };
  const status = (i: any) => !i.online ? "Pas de connexion au serveur. Les derniers changements partiront dès qu'elle revient." : i.left ? "Envoi en cours : garde CreaNote ouvert encore un instant." : "En ligne. La page suit tes changements tant que CreaNote est ouvert ici.";
  const facts = h("p.note", null, "On y voit seulement ce qui est posé sur le tableau : ni commentaires, ni « À trier », ni corbeille, ni noms. Toute personne qui a le lien peut regarder la page.");
  const off = () => {
    const go = h("button.primary", { onclick: async () => {
      go.setAttribute("disabled", ""); go.textContent = "Création…";
      try {
        const i = await rpc("page_on", { b }); await state(); on_(i);
      } catch (e) { fail(e); off(); }
    } }, icon("link", 15), "Créer le lien");
    box.replaceChildren(title(), h("p", null, "Un lien en lecture seule, à envoyer à un client. La page s'ouvre dans son navigateur, sans rien installer. S'il a CreaNote, elle s'ouvre dedans."), facts, h("div.row.end", null, go));
  };
  const on_ = (i: any) => {
    const line = h("p.wstate", { "data-ok": String(i.online && !i.left) }, status(i));
    const subs = kids("").concat([...S.board.items.keys()]).some((k) => { const v = item(k); return v?.type === "board" && !v.sc && !v.del; });
    box.replaceChildren(title(),
      h("div.linkrow", null, h("input.field.big", { value: i.link, readonly: true, "aria-label": "Lien de la page", onfocus: (e: Event) => (e.target as HTMLInputElement).select() }), h("button.primary", { onclick: async () => { await copyText(i.link); toast("Lien copié : colle-le dans un message."); } }, icon("copy", 15), "Copier")),
      line,
      ...(subs || !i.subs ? [h("label.check", null, h("input", { type: "checkbox", checked: i.subs, onchange: async (e: Event) => { try { await rpc("page_subs", { b, subs: (e.target as HTMLInputElement).checked }); } catch (x) { fail(x); } } }), h("span", null, "Montrer aussi les sous-tableaux", h("small", null, "Sinon, leurs cartes n'apparaissent pas sur la page.")))] : []),
      facts,
      // « web » : ici, le lien ouvrirait CreaNote au lieu de montrer ce que verra l'autre personne.
      h("div.row.end", null, h("button.quiet.danger", { onclick: () => cut(i) }, "Couper le lien"), h("button.quiet", { onclick: () => openExternal(i.link.replace("/v/#", "/v/?web#")) }, icon("eye", 15), "Voir la page")));
    const follow = async () => { if (!here() || !line.isConnected) return; const n = await state().catch(() => null); if (n && !n.on) return off(); if (n && line.isConnected) { line.textContent = status(n); line.dataset.ok = String(n.online && !n.left); } setTimeout(follow, n?.left ? 700 : 3000); };
    setTimeout(follow, 500);
  };
  const cut = (i: any) => {
    const go = h("button.primary.danger", { onclick: async () => { go.setAttribute("disabled", ""); go.textContent = "Coupure…"; try { await rpc("page_off", { b }); await state(); toast("Le lien ne marche plus."); off(); } catch (e) { fail(e); on_(i); } } }, "Couper le lien");
    box.replaceChildren(title(), h("b", null, "Couper ce lien pour de bon ?"), h("p", null, "La page s'efface du serveur et le lien ne montrera plus rien, même à ceux qui l'ont déjà. Ton tableau ne change pas. Tu pourras créer un nouveau lien."), h("div.row.end", null, h("button.quiet", { onclick: () => on_(i) }, "Retour"), go));
  };
  const i = await state().catch(fail); if (i && here()) i.on ? on_(i) : off();
}
type Person = { u: string; name: string; color: string; role: string; ready: boolean };
const names = (l: Person[]) => new Intl.ListFormat("fr-FR").format(l.map((x) => x.name || "Sans nom"));
/** Confirme puis change la clé du projet. Sans `who`, seules les invitations sont annulées. */
function revoke(body: HTMLElement, i: any, all: Person[], who: Person | null, back: () => void) {
  const stay = all.filter((x) => x !== who), ok = stay.filter((x) => x.ready), late = stay.filter((x) => !x.ready), n = who?.name || "cette personne";
  const go = h("button.primary.danger", { onclick: async () => {
    go.setAttribute("disabled", ""); no.setAttribute("disabled", ""); go.textContent = "Changement de clé…";
    try { await rpc("revoke", { project: i.project, out: who ? [who.u] : [], keep: ok.map((x) => x.u) }); toast(who ? `${n[0].toUpperCase() + n.slice(1)} n'a plus accès au projet.` : "Les invitations déjà envoyées ne marchent plus."); } catch (e) { fail(e); }
    back();
  } }, who ? "Retirer l'accès" : "Annuler les invitations"), no = h("button.quiet", { onclick: back }, "Retour");
  body.replaceChildren(h("b", null, who ? `Retirer ${n} du projet ?` : "Annuler toutes les invitations déjà envoyées ?"),
    h("ul.facts", null,
      who ? h("li", null, `${n[0].toUpperCase() + n.slice(1)} ne verra plus la suite du projet et ne pourra plus rien y modifier, même avec son ancienne invitation.`) : null,
      who ? h("li", null, "Ce qui est déjà sur son Mac y reste. CreaNote ne peut pas l'effacer.") : null,
      h("li", null, ok.length ? `${names(ok)} ${ok.length > 1 ? "gardent" : "garde"} l'accès, sans rien avoir à faire.` : "Personne d'autre ne garde l'accès."),
      late.length ? h("li", null, h("b", null, `${names(late)} ${late.length > 1 ? "n'ont" : "n'a"} pas encore ouvert le projet avec la dernière version de CreaNote.`), ` Il faudra ${late.length > 1 ? "leur" : "lui"} envoyer une nouvelle invitation.`) : null,
      who ? h("li", null, "Les invitations déjà envoyées ne marcheront plus.") : h("li", null, "Toute personne absente de cette liste perd l'accès.")),
    h("div.row.end", null, no, go));
}
function ended(body: HTMLElement, i: any, close: () => void) {
  body.replaceChildren(h("p", null, `Tu n'as plus accès au projet « ${i.title || "Sans titre"} ». Ta copie reste sur ce Mac, mais elle ne se met plus à jour et tes modifications ne sont plus envoyées.`),
    h("p.note", null, "Si c'est une erreur, demande une nouvelle invitation et colle-la ici : le projet reprendra à sa place."),
    h("div.row.end", null, h("button.quiet", { onclick: async () => { await rpc("leave", { project: i.project }); close(); emit("reload"); } }, "Garder pour moi"), h("button.primary", { onclick: () => { close(); openJoin(); } }, "Coller une invitation")));
}
function nameForm(body: HTMLElement, next: () => void) {
  const n = h<HTMLInputElement>("input.field.big", { placeholder: "Ton nom", value: S.me.name });
  body.replaceChildren(h("form.form", { onsubmit: async (e: Event) => { e.preventDefault(); if (!n.value.trim()) return; await saveMe({ name: n.value.trim(), color: S.me.color || "#0F6B5C" }); next(); } }, h("label", null, "Quel nom verront les autres ?", n), h("div.row.end", null, h("button.primary", null, "Continuer")))); n.focus();
}
/** Serveur des prochains partages. Le commun convient à presque tout le monde. */
async function relayRow(box: HTMLElement) {
  const { relay } = await rpc("init"), host = relay.url.replace(/^https?:\/\//, "");
  const form = () => {
    const u = h<HTMLInputElement>("input.field.big", { placeholder: "https://….workers.dev", value: relay.own ? relay.url : "" }), k = h<HTMLInputElement>("input.field.big", { type: "password", autocomplete: "off" });
    box.replaceChildren(h("form.form", { onsubmit: async (e: Event) => { e.preventDefault(); if (!u.value.trim()) return u.focus(); try { await rpc("relay", { url: u.value, key: k.value }); toast("Tes prochains partages passeront par ton serveur."); relayRow(box); } catch (x) { fail(x); } } },
      h("label", null, "Adresse de ton serveur", u), h("label", null, "Clé, s'il en demande une", k), h("p.note", null, "Tes partages actuels restent où ils sont. Tes invités n'ont rien à régler."), h("div.row.end", null, h("button.quiet", { type: "button", onclick: () => relayRow(box) }, "Annuler"), h("button.primary", null, "Enregistrer")))); u.focus();
  };
  box.replaceChildren(h("div.row.backup", null, h("small", null, relay.own ? `Tes partages passent par ton serveur : ${host}` : "Tes partages passent par le serveur commun de CreaNote, qui ne peut pas les lire. Tu peux aussi installer le tien."),
    relay.own ? h("button.quiet", { onclick: async () => { try { await rpc("relay", { url: "" }); relayRow(box); } catch (x) { fail(x); } } }, "Revenir au commun") : null, h("button.quiet", { onclick: form }, relay.own ? "Modifier" : "Utiliser mon serveur")));
}
/** Message prêt à envoyer. L'invité peut le coller en entier dans CreaNote. */
const invitation = (url: string, link: string) => `Je t'invite à travailler avec moi dans CreaNote (Mac Apple Silicon).

1. Installe l'application : ${url}
2. Ouvre CreaNote et colle ce message entier sur l'accueil.

${link}

Garde ce message pour toi : il donne accès au projet.`;
export const inviteIn = (t: string) => /creanote:\/\/rejoindre\/[\w-]+/.exec(t)?.[0] ?? /https?:\/\/[^\s/]+\/v\/(?:\?web)?#[\w-]{80,}/.exec(t)?.[0] ?? "";
export async function openJoin(link = "") {
  // Une page se regarde sans rien demander, si elle vient d'un serveur connu. Une invitation se confirme toujours.
  const p = inviteIn(link), i = p && await rpc("link_info", { link: p }).catch(() => null);
  if (i?.page && i.known) { try { const r = await rpc("join", { link: p }); emit("open", r.root); if (!i.here) toast("Page ajoutée à ton accueil, en lecture seule."); } catch (e) { fail(e); } return; }
  const l = h<HTMLInputElement>("input.field.big", { placeholder: "creanote://rejoindre/…", value: inviteIn(link) }), body = h("div.form");
  const m = modal("share", [h("h3", null, "Rejoindre un projet"), body]);
  const form = () => { body.replaceChildren(h("form.form", { onsubmit: async (e: Event) => { e.preventDefault(); try { const r = await rpc("join", { link: inviteIn(l.value) || l.value }); m.close(); toast("Projet ajouté à l'accueil. Il se remplit dès que la connexion est établie."); emit("open", r.root); } catch (x) { fail(x); } } }, h("label", null, "Colle l'invitation reçue, en entier", l), h("div.row.end", null, h("button.primary", null, "Rejoindre")))); l.focus(); };
  S.me.name ? form() : nameForm(body, form);
}

/** L'application se rouvre dans la langue choisie ; sans choix, elle suit celle du système. */
function speak(lang: string) {
  try { lang ? localStorage.setItem("langue", lang) : localStorage.removeItem("langue"); } catch {}
  setTimeout(restart, 400);
}
// --- Réglages ----------------------------------------------------------------------------------------------------------
export function openSettings() {
  const s = S.settings, n = h<HTMLInputElement>("input.field.big", { value: S.me.name, placeholder: "Ton nom" });
  const look = h("div.melook"), save = (color = S.me.color) => { const name = n.value.trim(); if (name !== S.me.name || color !== S.me.color) saveMe({ name, color }).catch(fail); show(); };
  // Montre à quoi ressemble la couleur, même quand on travaille seul.
  const show = () => look.replaceChildren(face({ name: n.value.trim(), color: S.me.color }, true), h("small", null, "Ta couleur : celle de l'application sur ce Mac, et celle de ton curseur, de tes tâches et de tes commentaires chez les autres."));
  n.oninput = show; n.onchange = () => save(); show();
  const pickOne = (k: string, l: [any, string][], cur: any, then?: (v: any) => void) => h("div.seg", null, l.map(([v, t]) => h("button", { class: cur === v ? "on" : "", onclick: (e: MouseEvent) => { const b = e.currentTarget as HTMLElement; b.parentElement!.querySelector(".on")?.classList.remove("on"); b.classList.add("on"); saveSettings({ [k]: v }); then?.(v); } }, t)));
  const check = (k: string, t: string, sub: string, def: boolean) => h("label.check", null, h("input", { type: "checkbox", checked: s[k] ?? def, onchange: (e: Event) => saveSettings({ [k]: (e.target as HTMLInputElement).checked }) }), h("span", null, t, h("small", null, sub)));
  const colors = ["#0F6B5C", "#C8553D", "#3B5B92", "#8154C7", "#B7791F", "#B83280", "#2B7A3D", "#4A5568"];
  const server = h("div.form"); if (!phone) relayRow(server).catch(fail);
  const m = modal("settings", [h("h3", null, "Réglages"), h("div.form", null, h("label", null, "Nom", n), h("div.swatches", null, colors.map((c) => h("button.dot", { "aria-label": c, class: c === S.me.color ? "on" : "", style: { "--c": c }, onclick: (e: MouseEvent) => { const b = e.currentTarget as HTMLElement; b.parentElement!.querySelector(".on")?.classList.remove("on"); b.classList.add("on"); save(c); } }))), look,
    h("h4", null, "Apparence"), pickOne("theme", [["auto", "Automatique"], ["light", "Clair"], ["dark", "Sombre"]], s.theme ?? "auto"), pickOne("scale", [[0.9, "Compact"], [1, "Normal"], [1.15, "Grand"]], s.scale ?? 1),
    h("h4", null, "Langue"), pickOne("lang", [["", "Automatique"], ["fr", "Français"], ["en", "English"]], s.lang ?? "", speak),
    h("h4", null, "Mes appareils"), h("div.row.backup", null, h("small", null, "Retrouve et modifie tes tableaux sur ton téléphone."), h("button.quiet", { onclick: () => { m.close(); emit("devices"); } }, icon("phone", 15), "Mes appareils")),
    phone ? null : h("h4", null, "Navigateur"), phone ? null : h("div.row.backup", null, h("small", null, "Envoie une image, une page ou un texte dans un tableau, en un clic depuis ton navigateur."), h("button.quiet", { onclick: () => { m.close(); openBrowser(); } }, icon("globe", 15), "Capturer depuis le navigateur")),
    phone ? null : h("h4", null, "Serveur de partage"), phone ? null : server,
    h("h4", null, "Tableau"), check("grid", "Aligner sur la grille", "Maintiens ⌘ pendant un déplacement pour l'ignorer.", true),
    check("minimap", "Mini-carte", "Plan du tableau en bas à gauche, quand il dépasse l'écran.", true),
    h("h4", null, "Sauvegarde automatique"), backupSection(() => m.close()),
    h("h4", null, "Archive"), h("div.row.backup", null, h("small", null, "Tous tes tableaux et leurs fichiers, dans une seule archive non chiffrée. Range-la en lieu sûr."), h("button.quiet", { onclick: () => saveArchive(S.home) }, "Tout sauvegarder"), h("button.quiet", { onclick: chooseArchive }, "Ouvrir une archive")),
    h("h4", null, "Confidentialité"), check("previews", "Charger les aperçus de liens automatiquement", "Contacte le site du lien dès que tu le colles. Désactivé, un clic est nécessaire.", false),
    native ? check("updates", "Chercher les mises à jour au lancement", "Demande au serveur de CreaNote le numéro de la dernière version. Rien de tes tableaux n'est envoyé.", true) : null, native ? updateRow() : null, h("div.row", null, h("button.quiet", { onclick: () => openNews() }, icon("bulb", 15), "Voir les nouveautés")),
    h("p.note", null, "Tes tableaux sont enregistrés sur ce Mac. Rien de leur contenu n'est envoyé tant que tu ne partages pas un projet ou que tu ne relies pas un téléphone."))], () => save());
}

// --- Claude ----------------------------------------------------------------------------------------------------------------------
const LEVELS = ["Aucun accès", "Lire", "Lire et dessiner"];
let claudeShown: (() => void) | null = null;
/** Le panneau suit en direct ce que fait Claude. */
export const claudeMoved = () => claudeShown?.();
export async function undoClaude(id: number) {
  try {
    const r = await send("claude_undo", { id });
    toast(!r.changed ? (r.kept ? "Tu as retouché ces cartes depuis : elles restent en place." : "C'était déjà annulé.") : r.kept ? "Annulé. Ce que tu as retouché depuis est resté." : "L'action de Claude est annulée.");
  } catch (e) { fail(e); }
  claudeMoved();
}
export async function openClaude() {
  const b = S.board.id, home = b === S.home, body = h("div.form"), m = modal("claude", [h("h3", null, "Claude"), body], () => { claudeShown = null; });
  const give = async (id: string, level: number | null) => {
    await rpc("claude_set", { b: id, level: level || null });
    // Un tableau parent peut encore donner l'accès : il faut alors un refus explicite.
    if (!level && (await rpc("claude", { b: id })).here.level) await rpc("claude_set", { b: id, level: 0 });
    show();
  };
  const link = async () => { try { await linkClaude(); toast("Dans l'application Claude, clique sur Installer."); } catch (e) { fail(e); } };
  const show = async () => {
    const i = await rpc("claude", { b }).catch(fail);
    if (!i || !body.isConnected) return;
    S.board.id === b && (S.board.claude = i.on ? i.here.level : 0); emit("chrome");
    const what = h("p.note", null, "Ce que Claude lit dans un tableau autorisé, textes et images, est envoyé à Anthropic pour qu'il te réponde. Il ne voit pas les autres. À ta demande, CreaNote pose aussi des images du web ou de ce Mac.");
    if (!i.on) return body.replaceChildren(h("p", null, "Demande un storyboard, un moodboard ou un planning à Claude : il le compose directement ici, avec tes images. Tu choisis à quels tableaux il a accès, et tout ce qu'il fait peut s'annuler."), what,
      h("div.row.end", null, h("button.primary", { onclick: async () => { await rpc("claude_set", { on: true }); await link(); show(); } }, icon("wand", 15), "Relier Claude")));
    const via = i.here.via !== null ? ` Suit « ${i.here.via || "Accueil"} », qui le contient.` : "";
    const others = i.boards.filter((x: any) => x.id !== b);
    body.replaceChildren(
      h("h4", null, home ? "Tous tes tableaux" : `« ${S.board.meta.title || "Sans titre"} »`),
      h("div.seg", { "data-level": i.here.level }, LEVELS.map((t, n) => h("button", { class: i.here.level === n ? "on" : "", "aria-pressed": String(i.here.level === n), onclick: () => give(b, n) }, t))),
      h("p.note", null, (home ? "L'accueil contient tout : ce choix vaut pour tous tes tableaux." : "Vaut aussi pour les tableaux qu'il contient.") + via + (S.board.project ? " Ce projet est partagé : Claude lira aussi ce que les autres y écrivent." : "")),
      what,
      ...(others.length ? [h("h4", null, "Autres tableaux"), h("div.people", null, others.map((x: any) => h("div.row", null, h("button.name", { onclick: () => { m.close(); emit("open", x.id); } }, x.title || "Sans titre"), h("small", null, LEVELS[x.level]), x.level ? h("button.quiet", { onclick: () => give(x.id, 0) }, "Retirer") : null)))] : []),
      h("h4", null, "Ce que Claude a fait"),
      h("div.people.log", null, i.log.length ? i.log.map((x: any) => h("div.row" + (x.undone ? ".undone" : ""), null, h("span", null, x.what, h("small", null, ` ${x.title || "Sans titre"}, ${dueLabel(x.at)}`)), x.wrote ? x.undone ? h("small", null, "Annulé") : h("button.quiet", { onclick: () => undoClaude(x.id) }, "Annuler") : null)) : h("p.note", null, "Rien pour l'instant.")),
      h("div.row.end", null, h("button.quiet.danger", { onclick: async () => { await rpc("claude_set", { on: false }); show(); } }, "Couper l'accès"), h("button.quiet", { onclick: (e: MouseEvent) => menu((e.currentTarget as HTMLElement).getBoundingClientRect(), [{ label: "Dans l'application Claude", run: link }, { label: "Copier la commande pour Claude Code", run: async () => { try { await copyText(await claudeCommand()); toast("Commande copiée : colle-la dans le Terminal."); } catch (e) { fail(e); } } }]) }, i.seen ? "Relier à nouveau" : "Relier Claude")));
  };
  claudeShown = show; show();
}

// --- Notifications -------------------------------------------------------------------------------------------------------------
export async function openNotices(a: DOMRect) {
  const l = await rpc("notices", { seen: true });
  const close = popover(a, h("div.notices", null, l.length ? l.map((n: any) => h("button.res" + (n.seen ? "" : ".new"), { onclick: () => { close(); emit("open", n.b, n.item); } }, icon(n.kind === "remind" ? "bell" : n.kind === "assign" ? "assign" : "comment", 16), h("span", null, h("b", null, n.body), h("small", null, dueLabel(n.at))))) : h("p.empty", null, "Mentions, tâches assignées et rappels apparaîtront ici.")));
  emit("chrome");
}

// --- Export -------------------------------------------------------------------------------------------------------------------------
export const done = (p: Promise<any>) => p.then((r) => phone ? void (r.shared || toast(`« ${r.name} » téléchargé.`)) : toast(`« ${r.name} » enregistré dans Téléchargements`, { label: "Afficher", run: () => reveal(r.path) })).catch(fail);
export function exportMenu(a: DOMRect) {
  const img = (f: "png" | "pdf" | "pdf-large") => { toast("Préparation de l'export…"); done(exportImage(f)); };
  menu(a, [{ label: "PDF", run: () => img("pdf") }, { label: "PDF grand format", run: () => img("pdf-large") }, { label: "Image PNG", run: () => img("png") }, "-", { label: "Word", run: () => done(exportText("docx")) }, { label: "Markdown", run: () => done(exportText("md")) }, { label: "Texte brut", run: () => done(exportText("txt")) }, "-", { label: "Toutes les images et tous les fichiers (ZIP)", run: () => done(exportText("zip")) }, { icon: icon("archive", 16), label: "Archive CreaNote, avec les sous-tableaux", run: () => saveArchive() }]);
}

// --- Modèles ----------------------------------------------------------------------------------------------------------------------------
type Tpl = { title: string; icon: Icon; color: string; note: string; items: Item[] };
const T = (s: string, k = "p") => ({ d: [[s, {}], ["\n", k === "p" ? {} : { k }]] as any });
const BUILTIN: Tpl[] = [
  { title: "Planche d'ambiance", icon: "brush", color: "peche", note: "Images, couleurs et mots-clés", items: [{ type: "note", x: 0, y: 0, w: 560, color: "transparent", text: T("Direction visuelle", "h1") }, { type: "sketch", x: 0, y: 90, w: 340 }, { type: "sketch", x: 360, y: 90, w: 200, sw: 700, sh: 850 }, { type: "sketch", x: 0, y: 350, w: 340, sh: 500 }, { type: "swatch", x: 360, y: 350, w: 95, h: 95, hex: "#c8553d" }, { type: "swatch", x: 465, y: 350, w: 95, h: 95, hex: "#e2a93b" }, { type: "swatch", x: 360, y: 455, w: 95, h: 65, hex: "#3b5b92" }, { type: "swatch", x: 465, y: 455, w: 95, h: 65, hex: "#d9d3c7" }, { type: "column", x: 600, y: 90, title: "Mots-clés", kids: [{ type: "note", text: "Ambiance, matière, lumière…" }, { type: "note", text: "Ce qu'on veut éviter" }] }] },
  { title: "Brief créatif", icon: "case", color: "bleu", note: "Objectif, public, livrables", items: [{ type: "column", x: 0, y: 0, w: 320, title: "Projet", kids: [{ type: "note", text: T("Contexte", "h2") }, { type: "note", text: T("Objectif", "h2") }, { type: "note", text: T("Public", "h2") }] }, { type: "column", x: 340, y: 0, w: 320, title: "Livrables", kids: [{ type: "todo", kids: ["Formats attendus", "Dates clés", "Budget validé"].map((text) => ({ type: "task", text })) }] }, { type: "column", x: 680, y: 0, w: 320, title: "Références", kids: [{ type: "link" }, { type: "note", text: "Ce qui nous inspire, et pourquoi" }] }] },
  { title: "Storyboard", icon: "clap", color: "lilas", note: "Six plans avec description", items: Array.from({ length: 6 }, (_, i) => [{ type: "sketch", x: (i % 3) * 330, y: Math.floor(i / 3) * 340, w: 310, sw: 1000, sh: 562 }, { type: "note", x: (i % 3) * 330, y: Math.floor(i / 3) * 340 + 190, w: 310, text: `Plan ${i + 1} : ` }]).flat() },
  { title: "Suivi de projet", icon: "target", color: "menthe", note: "À faire, en cours, terminé", items: ["À faire", "En cours", "Terminé"].map((title, i) => ({ type: "column", x: i * 300, y: 0, title, kids: i ? [] : [{ type: "todo", kids: ["Première tâche", "Deuxième tâche"].map((text) => ({ type: "task", text })) }] })) },
  { title: "Carte mentale", icon: "bulb", color: "jaune", note: "Une idée et ses branches", items: [{ type: "note", id: "c", x: 320, y: 200, w: 220, color: "jaune", text: T("Idée centrale", "h2") }, ...[[0, 40], [640, 40], [0, 380], [640, 380]].flatMap(([x, y], i) => [{ type: "note", id: "n" + i, x, y, w: 220, text: `Branche ${i + 1}` }, { type: "line", a: { id: "c", x: 0, y: 0 }, b: { id: "n" + i, x: 0, y: 0 }, ha: false }])] },
];
export async function templatesFor(anchor: HTMLElement) {
  const mine = await rpc("templates"), b = S.board.id;
  const use = async (run: () => Promise<void>) => { m.close(); try { await run(); emit("open", b); } catch (e) { fail(e); } };
  const card = (t: any, run: () => Promise<void>) => h("button.tpl", { onclick: () => use(run) }, h("span.tile", { "data-color": t.color ?? "bleu" }, icon((t.icon ?? "board") as Icon, 26)), h("b", null, t.title), h("small", null, t.note ?? "Ton modèle"));
  const m = modal("templates", [h("h3", null, "Partir d'un modèle"), h("div.grid", null, BUILTIN.map((t) => card(t, async () => { const ops: any[] = [], ref = new Map<string, string>(); const add = (v: Item, parent?: string, o = 0) => { const { kids: k, id: name_, ...rest } = v, id = uid(); if (name_) ref.set(name_, id); if (rest.type === "line") for (const e of ["a", "b"]) rest[e] = { ...rest[e], id: ref.get(rest[e].id) }; ops.push({ o: "new", id, v: { ...rest, ...(parent ? { in: parent, o } : {}) } }); k?.forEach((c: Item, i: number) => add(c, id, i + 1)); }; t.items.forEach((v) => add(v)); if (!S.board.meta.title || S.board.meta.title === "Sans titre") ops.push({ o: "meta", k: "title", v: t.title }); ops.push({ o: "meta", k: "icon", v: t.icon }, { o: "meta", k: "color", v: t.color }); await edit(ops); }))),
    mine.length ? h("h4", null, "Tes modèles") : null, h("div.grid", null, mine.filter((t: any) => t.id !== b).map((t: any) => card(t, async () => { const d = await rpc("open", { id: t.id }); await send("transfer", { src: t.id, ids: Object.entries(d.items).filter(([, v]: any) => !v.in && !v.on && !v.del).map(([i]) => i), dst: b, copy: true }); })))]);
  void anchor;
}

// --- Fichiers et liens -----------------------------------------------------------------------------------------------------------------------
export async function fileItem(f: Blob, name_: string): Promise<Item> {
  const r = await addFile(f, name_);
  if (r.w && !/svg|pdf/.test(r.mime)) return { type: "image", file: r.file, name: r.name, mime: r.mime, size: r.size, nw: r.w, nh: r.h, w: Math.min(320, Math.max(80, r.w)) };
  return { type: "file", file: r.file, name: r.name, mime: f.type || r.mime, size: r.size, ...(r.prev ? { prev: r.prev } : {}) };
}
export async function loadPreview(id: string) {
  const url = item(id)?.url; if (!url) return;
  try {
    const p = await rpc("preview", { url });
    if (!item(id)) return;
    if (p.image && p.prev) return edit(set(id, { type: "image", file: p.prev.file, nw: p.prev.w, nh: p.prev.h, w: Math.min(320, p.prev.w || 320), url: null, seen: null, name: url.split("/").pop()!.split("?")[0] || "image" }));
    edit(set(id, { title: item(id)!.title || p.title || null, desc: p.desc || null, prev: p.prev?.file ?? null, seen: true }));
  } catch { toast("Aperçu indisponible : le site ne répond pas ou refuse l'accès."); }
}
on("preview", loadPreview);
on("seturl", async (id: string, t: string) => {
  t = t.trim(); if (!t) return;
  if (!/^\w+:/.test(t)) t = "https://" + t;
  await edit(set(id, { url: t })); if (S.settings.previews) loadPreview(id);
});
on("geocode", async (id: string, q: string) => { try { const r = await rpc("geocode", { q }); edit(set(id, { place: r.place, lat: r.lat, lon: r.lon })); emit("local", id, { play: 1 }); } catch (e) { fail(e); } });
export { size, youtube, strokes, fileUrl, rect };
export type { Entry };
