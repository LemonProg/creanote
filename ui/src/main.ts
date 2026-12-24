import { S, Item, Op, item, kids, edit, set, on, emit, uid, plain, load, saved, send, remoteChange, readOnly, orderAt, topZ, saveSettings } from "./state";
import { rpc, listen, native, phone, saveCopy, settled, reveal, copyText, pendingLink, nativeZoom } from "./api";
import * as tel from "@tel";
import { h, menu, mod, toast, closePop, track, clamp, Entry, key } from "./dom";
import { icon, Icon } from "./icons";
import { paint } from "./accent";
import { face, build, react, TYPE_NAMES, WIDTH } from "./cards";
import * as C from "./canvas";
import * as P from "./panels";
import * as table from "./table";
import { current, Live } from "./editor";
import { finishDrawing } from "./draw";
import { proposeUpdate, updateProgress } from "./update";
import { ACTIONS } from "./actions";
import { openTasks } from "./tasks";
import { backupMoved, backupReminder, openRestore } from "./sauvegarde";
import { chooseArchive, newsOnce, openNews, openVersions, readArchive, saveArchive } from "./versions";
import { openDevices } from "./devices";
import { browserSeen, captured, openBrowser } from "./browser";
import { toggleMinimap } from "./minimap";
import { noteToTasks, tasksToNote } from "./convert";

const app = document.getElementById("app")!;
const tools = h("nav.tools", { "aria-label": "Outils" }), top_ = h("header.top"), zoom = h("div.zoom"), textHost = h("div.texthost");
const show = h("div.showbar", { hidden: true });
app.append(top_, h("div.main", null, tools, C.stage, P.side), show);
C.stage.append(zoom, textHost);

// --- Ouverture et navigation -----------------------------------------------------------
const back: string[] = [], fwd: string[] = [];
let opening = 0;
async function open(id: string, focus?: string, how: "push" | "back" | "keep" = "push") {
  if (S.board?.infos[id]?.away && id !== S.home) return toast("Ce tableau est gardé sur ton Mac. Pour le voir ici, coche-le dans Réglages, Mes appareils.");
  const turn = ++opening;
  if (S.board?.id === id && how === "push" && focus) return focusOn(focus);
  // Une saisie ou un dessin en cours appartient au tableau que l'on quitte.
  await settle();
  if (turn !== opening) return;
  const from = S.board?.id;
  try { if (!(await load(id))) return; } catch (e) { P.fail(e); return; }
  if (turn !== opening) return;
  if (how === "push" && from && from !== id) { back.push(from); fwd.length = 0; }
  localStorage.setItem("last", id);
  status = stateOf();
  C.reset(); P.renderSide(); chrome(); toolbar();
  document.title = S.board.meta.title || "CreaNote";
  if (focus) focusOn(focus);
  presence(true);
}
/** Enregistre tout ce qui est en cours de saisie. */
async function settle() {
  finishDrawing(); await P.drawn(); closePop(); table.commit();
  const a = document.activeElement as HTMLElement | null; if (a?.matches("input,textarea")) a.blur();
  await C.stopEdit(); await current?.flush(); await saved();
}
function focusOn(id: string) {
  const v = item(id); if (!v) return;
  if (v.del) return P.showSide("trash");
  C.reveal(id); setTimeout(() => { C.pick([v.type === "msg" ? v.in : id]); if (v.type === "doc") P.openDoc(id); }, 120);
}
on("open", (id: string, focus?: string) => open(id, focus));
on("reload", () => open(S.board.id, undefined, "keep"));
on("reveal", (id: string) => C.reveal(id));
const goBack = () => { const b = back.pop(); if (b) { fwd.push(S.board.id); open(b, undefined, "back"); } };
const goFwd = () => { const b = fwd.pop(); if (b) { back.push(S.board.id); open(b, undefined, "back"); } };
const goUp = () => { const p = S.board.path[S.board.path.length - 2]; if (p) open(p.id); };

// --- Barre du haut ------------------------------------------------------------------------
const ib = (ic: Icon, title: string, run: (e: MouseEvent) => void, on_ = false, more?: Node | string) => h("button.ib" + (on_ ? ".on" : ""), { title, "aria-label": title, onclick: run }, icon(ic), more);
const at = (e: MouseEvent) => (e.currentTarget as HTMLElement).getBoundingClientRect();
const starred = () => (S.settings.favs ?? []).includes(S.board.id);
function star() { const l: string[] = S.settings.favs ?? [], was = starred(); saveSettings({ favs: was ? l.filter((i) => i !== S.board.id) : [...l, S.board.id] }); chrome(); toast(was ? "Retiré des favoris." : `Ajouté aux favoris : retrouve-le avec ${key("⌘K")}.`); }
let unseen = 0, status = "";
function chrome() {
  if (!S.board) return;
  const p = S.board.path, last = p[p.length - 1], home = S.board.id === S.home, n = kids("unsorted").length;
  const title = h("span.crumb.now", { title: "Double-clique pour renommer", ondblclick: (e: MouseEvent) => home || readOnly() ? 0 : rename(e.currentTarget as HTMLElement, S.board.meta.title, (t) => edit([{ o: "meta", k: "title", v: t }])) }, S.board.meta.title || "Sans titre");
  if (phone) return phoneTop(home, n);
  const crumbs = p.slice(0, -1).map((b) => h("button.crumb", { "data-drop": b.id, onclick: () => open(b.id) }, b.id === S.home ? icon("home", 16) : b.title || "Sans titre"));
  const short = crumbs.length > 4 ? [crumbs[0], h("span.crumb", null, "…"), ...crumbs.slice(-2)] : crumbs;
  top_.replaceChildren(
    h("div.left", { "data-tauri-drag-region": "" }, ib("back", `Retour (${key("⌘[")})`, goBack), ib("next", `Suivant (${key("⌘]")})`, goFwd), h("div.crumbs", null, short.flatMap((c) => [c, h("i", null, "/")]), home ? icon("home", 16) : null, title, home ? null : h("button.ib.fav" + (starred() ? ".on" : ""), { title: starred() ? "Retirer des favoris" : "Ajouter aux favoris", "aria-label": "Favori", "aria-pressed": String(starred()), onclick: star }, icon("star", 16)), S.board.meta.tpl ? h("span.pill", null, "Modèle") : null, S.board.role === "reader" ? h("span.pill", null, "Lecture seule") : null)),
    h("div.right", null,
      S.board.sync ? h("span.sync." + (status || "offline"), { title: status === "online" ? "Synchronisé" : status === "removed" ? "Tu n'as plus accès à ce projet" : status === "refused" ? "Le serveur a refusé l'accès" : status === "full" ? "Ce projet a atteint sa limite de place sur le serveur" : "Hors ligne : tes modifications partiront à la reconnexion" }) : null,
      h("div.faces", null, [...peers.values()].filter((x) => x.b === S.board.id).slice(0, 5).map((x) => face({ name: x.n, color: x.c }))),
      home ? null : h("button.txt" + (S.board.web ? ".on" : ""), { title: S.board.web ? "Ce tableau est visible sur le web avec un lien" : "Partager ce tableau", onclick: () => P.openShare() }, icon(S.board.web ? "globe" : "share", 16), "Partager"),
      ib("search", `Rechercher ou agir (${key("⌘K")})`, () => P.openSearch()), home ? null : ib("export", "Exporter", (e) => P.exportMenu(at(e))), home ? null : ib("present", "Présenter", () => present(true)),
      h("button.txt" + (S.board.claude ? ".on" : ""), { title: S.board.claude === 2 ? "Claude peut lire et dessiner ici" : S.board.claude ? "Claude peut lire ce tableau" : "Claude n'a pas accès à ce tableau", onclick: () => P.openClaude() }, icon("wand", 16), "Claude"),
      ib("todo", "Mes tâches (T)", () => openTasks()),
      ib("bell", "Notifications", (e) => { unseen = 0; P.openNotices(at(e)); }, false, unseen ? h("b.count", null, String(unseen)) : ""),
      ib("settings", "Réglages", (e) => menu(at(e), [{ icon: icon("settings", 16), label: "Réglages", run: P.openSettings }, { icon: icon("users", 16), label: "Rejoindre un projet", run: () => P.openJoin() }, { icon: icon("undo", 16), label: "Versions de ce tableau", run: openVersions }, { icon: icon("moon", 16), label: "Mode sombre", key: "⌘⇧D", run: dark }, { icon: icon("more", 16), label: "Raccourcis clavier", run: shortcuts }])),
      h("button.txt" + (P.sideMode() === "unsorted" ? ".on" : ""), { "data-drop": S.board.id === "" ? null : null, onclick: () => P.openSide("unsorted") }, icon("unsorted", 16), "À trier", n ? h("b.count", null, String(n)) : null)));
  void last;
}
/** Sur téléphone : le tableau parent, le titre, et tout le reste dans un menu. */
function phoneTop(home: boolean, n: number) {
  const ro = readOnly(), i = (k: Icon) => icon(k, 18), title = h("button.crumb.now", { onclick: () => home || ro ? 0 : rename(title, S.board.meta.title, (t) => edit([{ o: "meta", k: "title", v: t }])) }, home ? "Accueil" : S.board.meta.title || "Sans titre");
  const more = (e: MouseEvent) => menu(at(e), [
    { icon: i("todo"), label: "Mes tâches", run: openTasks }, { icon: i("unsorted"), label: n ? `À trier (${n})` : "À trier", run: () => P.showSide("unsorted") }, { icon: i("bell"), label: unseen ? `Notifications (${unseen})` : "Notifications", run: () => { unseen = 0; P.openNotices(new DOMRect(0, 0, 0, 0)); } }, "-",
    !ro && { icon: i("undo"), label: "Annuler", run: () => emit("undo") }, !ro && { icon: i("redo"), label: "Rétablir", run: () => emit("redo") }, { icon: i("eye"), label: "Voir tout le tableau", run: () => C.fit() }, "-",
    !home && { icon: i("star"), label: starred() ? "Retirer des favoris" : "Ajouter aux favoris", run: star }, !home && { icon: i("present"), label: "Présenter", run: () => present(true) }, { icon: i("trash"), label: "Corbeille", run: () => P.showSide("trash") }, { icon: i("settings"), label: "Réglages", run: tel.openSettings }]);
  top_.replaceChildren(h("div.left", null, home ? null : ib("up", "Tableau parent", goUp), title, ro ? h("span.pill", null, "Lecture seule") : null),
    h("div.right", null, h("button.ib", { "aria-label": "Synchronisation", onclick: () => tel.openStatus(status) }, h("span.sync." + (status || "offline"))), ib("search", "Rechercher", () => P.openSearch()), ib("more", "Plus", more, false, unseen ? h("b.count", null, String(unseen)) : "")));
}
on("chrome", chrome); on("me", () => { look(); chrome(); presence(true); }); on("meta", () => { const p = S.board.path[S.board.path.length - 1]; if (p) p.title = S.board.meta.title ?? ""; if (!(document.activeElement as any)?.dataset?.rename) chrome(); });
on("items", () => chromeSoon());
let soon = 0; const chromeSoon = () => { soon ||= requestAnimationFrame(() => { soon = 0; if (!top_.querySelector("input")) chrome(); }); };

function rename(el: HTMLElement, value: string, save: (t: string) => void) {
  const i = h<HTMLInputElement>("input.rename.ctl", { value: value ?? "" }); let over = false;
  const end = (ok: boolean) => { if (over) return; over = true; i.replaceWith(el); if (ok && i.value.trim() && i.value !== value) save(i.value.trim()); };
  i.onblur = () => end(true); i.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") end(true); if (e.key === "Escape") end(true); };
  i.style.width = Math.max(110, el.offsetWidth + 24) + "px"; el.replaceWith(i); i.focus(); i.select();
}
function renameCard(id: string) {
  const v = item(id)!, el = C.node(id)?.querySelector<HTMLElement>("[data-rename]"); if (!el || readOnly()) return;
  if (v.type === "board") { const t = S.board.infos[v.ref]?.title ?? ""; rename(el, t, (n) => { S.board.infos[v.ref] = { ...S.board.infos[v.ref], title: n }; edit([{ b: v.ref, o: "meta", k: "title", v: n }]); emit("items", [id], false); }); }
  else rename(el, v.title ?? "", (n) => edit(set(id, { title: n })));
}

// --- Création ----------------------------------------------------------------------------------
type Tool = { t: string; ic: Icon; name: string };
const TOOLS: Tool[] = [{ t: "note", ic: "note", name: "Note" }, { t: "link", ic: "link", name: "Lien" }, { t: "todo", ic: "todo", name: "Tâches" }, { t: "line", ic: "line", name: "Ligne" }, { t: "board", ic: "board", name: "Tableau" }, { t: "column", ic: "column", name: "Colonne" }, { t: "comment", ic: "comment", name: "Comment." }, { t: "table", ic: "table", name: "Tableur" }];
const MORE: Tool[] = [{ t: "sketch", ic: "sketch", name: "Croquis" }, { t: "swatch", ic: "swatch", name: "Couleur" }, { t: "doc", ic: "doc", name: "Document" }, { t: "map", ic: "map", name: "Lieu" }];
function blank(t: string): Item {
  if (t === "note") return { type: t, text: "" };
  if (t === "column" || t === "todo") return { type: t, ...(t === "column" ? { title: "" } : {}) };
  if (t === "swatch") return { type: t, hex: P.suggestColor(), title: "" };
  if (t === "table") return table.newTable();
  if (t === "doc") return { type: t, title: "", text: "" };
  return { type: t };
}
async function create(id: string, v: Item) {
  if (readOnly()) return;
  C.stopEdit();
  const ops: Op[] = [];
  if (v.type === "board" && !v.ref) {
    v.ref = await rpc("new_board", { title: "Sans titre", meta: { color: "bleu" } });
    S.board.infos[v.ref] = { title: "Sans titre", color: "bleu", cards: 0, boards: 0 };
  }
  ops.push({ o: "new", id, v });
  const first = uid(); if (v.type === "todo") ops.push({ o: "new", id: first, v: { type: "task", in: id, o: 1, text: "" } });
  edit(ops); C.pick([id]);
  requestAnimationFrame(() => {
    if (v.type === "note" && plain(item(id)?.text) === "") C.editText(id); else if (v.type === "todo") C.editText(first);
    else if (v.type === "board" || v.type === "doc") renameCard(id); else if (v.type === "comment") C.node(id)?.querySelector<HTMLElement>(".composer")?.click();
    else if (v.type === "column" || v.type === "link" || v.type === "map") C.node(id)?.querySelector<HTMLInputElement>("input.field")?.focus();
  });
}
on("create", create);
function spot(w = 260, hh = 100) {
  const r = C.stage.getBoundingClientRect(), c = C.toWorld(r.left + r.width / 2, r.top + r.height / 2.4); let x = C.snap(c.x - w / 2), y = C.snap(c.y - hh / 2);
  const busy = () => kids("").some((i) => { const v = item(i)!; return v.type !== "line" && Math.abs((v.x ?? 0) - x) < 12 && Math.abs((v.y ?? 0) - y) < 12; });
  while (busy()) { x += 20; y += 20; }
  return { x, y, z: topZ() };
}
/** Un outil se glisse sur le tableau, ou se clique pour créer au centre. */
function toolButton(t: Tool) {
  const el = h("button.tool", { title: t.name }, icon(t.ic, 21), h("span", null, t.name));
  el.addEventListener("pointerdown", (e) => {
    if (e.button) return; e.preventDefault(); C.stopEdit();
    let g: HTMLElement | null = null, drop: any = null;
    track(e, (m) => {
      if (!g && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 5) { g = h("div.toolghost", null, icon(t.ic, 26)); document.body.append(g); }
      if (g) { g.style.transform = `translate(${m.clientX}px, ${m.clientY}px)`; drop = C.findDrop(m.clientX, m.clientY, [t.t], new Set()); }
    }, (u, no) => {
      g?.remove(); C.endDrop(); if (no) return;
      const id = uid(), w = WIDTH[t.t] ?? 200;
      if (phone && ["note", "todo", "board", "doc", "column", "link", "comment"].includes(t.t)) tel.grab();
      if (!g || !drop) { if (t.t === "line") { const s = spot(200, 0); return void create(id, { type: "line", a: { x: s.x, y: s.y }, b: { x: s.x + 200, y: s.y } }); } return void create(id, { ...blank(t.t), ...spot(w) }); }
      const p = C.toWorld(u.clientX, u.clientY);
      if (t.t === "line") { if (drop.kind !== "none") create(id, { type: "line", a: { x: C.snap(p.x), y: C.snap(p.y) }, b: { x: C.snap(p.x + 160), y: C.snap(p.y) } }); }
      else if (drop.kind === "slot") create(id, { ...blank(t.t), in: drop.id, o: orderAt(drop.id, drop.at) });
      else if (drop.kind === "attach") create(id, { ...blank(t.t), on: drop.id }).then(() => { S.sel.clear(); P.openComment(id, C.node(drop.id)!, true); });
      else if (drop.kind === "canvas") create(id, { ...blank(t.t), x: C.snap(p.x - Math.min(w / 2, 90)), y: C.snap(p.y - 20), z: topZ() });
    });
  });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); create(uid(), { ...blank(t.t), ...spot() }); } });
  return el;
}
function chooseFiles(accept?: string) { const i = h<HTMLInputElement>("input", { type: "file", multiple: true, accept, onchange: () => addFiles([...i.files!]) }); i.click(); }
async function addFiles(files: File[], p?: { x: number; y: number }, slot?: { id: string; at: number }) {
  if (readOnly() || !files.length) return;
  const old = files.find((f) => /\.creanote$/i.test(f.name)); if (old) return readArchive(old);
  const many = files.length > 1 && !p && !slot; if (many) P.showSide("unsorted");
  if (files.length > 3) toast(`Ajout de ${files.length} fichiers…`);
  const made: string[] = []; let dy = 0;
  for (const [i, f] of files.entries()) try {
    const v = await P.fileItem(f, f.name || "image.png"), id = uid();
    if (slot) Object.assign(v, { in: slot.id, o: orderAt(slot.id, slot.at + i) }); else if (many) Object.assign(v, { in: "unsorted", o: Date.now() + i }); else if (p) { Object.assign(v, { x: C.snap(p.x + (i % 4) * 340), y: C.snap(p.y + dy), z: topZ() }); if (i % 4 === 3) dy += 320; } else Object.assign(v, spot());
    edit([{ o: "new", id, v }]); made.push(id);
  } catch (e) { P.fail(e); }
  if (!many) C.pick(made);
}

// --- Barre de gauche : outils, ou options de la sélection -------------------------------------------
const opt = (ic: Icon, name: string, run: (r: DOMRect) => void, on_ = false) => h("button.tool.opt" + (on_ ? ".on" : ""), { title: name, "aria-pressed": String(on_), onclick: (e: MouseEvent) => run(at(e)) }, icon(ic, 19), h("span", null, name));
function toolbar() {
  if (!S.board) return;
  const ids = [...S.sel].filter((i) => item(i)), v = ids.length ? item(ids[0])! : null, trash = h("button.tool.trash" + (P.sideMode() === "trash" ? ".on" : ""), { title: "Corbeille", "data-drop": "trash", onclick: () => P.openSide("trash") }, icon("trash", 20), h("span", null, "Corbeille"));
  if (S.board.role === "reader") { tools.replaceChildren(h("div.group", null, h("p.hint", null, "Lecture seule"))); return; }
  if (phone && !v) {
    const by = (l: string[]) => l.map((t) => toolButton([...TOOLS, ...MORE].find((x) => x.t === t)!));
    tools.replaceChildren(h("div.group", null, by(["note", "todo"]), opt("photos", "Photo", () => chooseFiles("image/*,video/*")), by(["board", "link", "column", "sketch"]), opt("draw", "Dessin", P.drawOnBoard), by(["doc", "table", "line", "comment", "swatch"]), opt("upload", "Fichier", () => chooseFiles()))); return;
  }
  if (!v) { tools.replaceChildren(h("div.group", null, TOOLS.map(toolButton), h("i.rule"), MORE.map(toolButton), opt("upload", "Fichier", () => chooseFiles()), opt("draw", "Dessin", P.drawOnBoard)), trash); return; }
  const same = ids.every((i) => item(i)!.type === v.type), t = same ? v.type : "", one = ids.length === 1, all = (kv: Item) => edit(ids.flatMap((i) => set(i, kv))), o: (HTMLElement | null | false)[] = [];
  if (table.cell && one && t === "table") {
    let x: Item = {}; const tv = item(table.cell.id)!; { const r = table.axis(tv, "r:")[table.cell.r], c = table.axis(tv, "k:")[table.cell.c]; x = tv[`c:${r?.id}:${c?.id}`] ?? {}; }
    const FM: [string, string][] = [["SOMME", "Additionne"], ["MOYENNE", "Moyenne"], ["NB", "Compte les nombres"], ["NBVAL", "Compte les cellules remplies"], ["MIN", "Plus petite valeur"], ["MAX", "Plus grande valeur"], ["SI", "Condition"], ["SOMME.SI", "Somme conditionnelle"], ["NB.SI", "Compte conditionnel"], ["ARRONDI", "Arrondi"], ["AUJOURDHUI", "Date du jour"], ["RECHERCHEV", "Recherche verticale"]];
    o.push(opt("sigma", "Formule", (r) => menu(r, FM.map(([n, d]) => ({ label: `${n} : ${d}`, run: () => table.editCell(`=${n}(`) })), { side: "right" })),
      opt("type", "Type", (r) => menu(r, ([[undefined, "Automatique"], ["text", "Texte"], ["num", "Nombre"], ["cur", "Monnaie"], ["pct", "Pourcentage"], ["date", "Date"], ["check", "Case à cocher"]] as const).map(([k, n]) => ({ label: n, on: x.t === k, run: () => table.eachCell((c) => ({ ...c, t: k })) })), { side: "right" })),
      opt("bold", "Gras", () => table.eachCell((c) => ({ ...c, b: c.b ? undefined : 1 })), !!x.b), opt("center", "Aligner", (r) => menu(r, ([["left", "À gauche"], ["center", "Au centre"], ["right", "À droite"]] as const).map(([k, n]) => ({ label: n, on: x.al === k, run: () => table.eachCell((c) => ({ ...c, al: k })) })), { side: "right" })),
      opt("color", "Fond", (r) => P.colorPop(r, x.bg, (c) => table.eachCell((y) => ({ ...y, bg: c ?? undefined })))), opt("plus", "Ligne", () => table.insert(ids[0], "r:", table.cell!.r + 1)), opt("cols", "Colonne", () => table.insert(ids[0], "k:", table.cell!.c + 1)));
  } else {
    if (t === "line") o.push(opt("color", "Couleur", (r) => P.colorPop(r, v.color, (c) => all({ color: c }))), opt("minus", "Épaisseur", (r) => menu(r, [1, 2, 4, 7].map((n) => ({ label: ["Fine", "Normale", "Épaisse", "Très épaisse"][[1, 2, 4, 7].indexOf(n)], on: (v.weight ?? 2) === n, run: () => all({ weight: n }) })), { side: "right" })), opt("more", "Pointillés", () => all({ dash: v.dash ? null : true }), !!v.dash), opt("arrow", "Flèches", (r) => menu(r, [{ label: "À la fin", on: v.ha !== false && !v.hb, run: () => all({ ha: null, hb: null }) }, { label: "Aux deux bouts", on: v.ha !== false && !!v.hb, run: () => all({ ha: null, hb: true }) }, { label: "Aucune", on: v.ha === false, run: () => all({ ha: false, hb: null }) }], { side: "right" })), one && opt("type", "Étiquette", () => C.editLabel(ids[0])));
    if (t === "board") o.push(one && opt("color", "Icône", (r) => P.boardStyle(v.ref, r)));
    if (t === "task") o.push(opt("calendar", "Échéance", (r) => P.duePop(ids, r), !!v.due), opt("assign", "Assigner", (r) => P.assignPop(ids, r), !!v.who));
    if (t === "todo" || t === "table") o.push(opt("title", "Titre", () => { all({ title: v.title == null ? "" : null }); if (v.title == null) setTimeout(() => C.node(ids[0])?.querySelector<HTMLInputElement>(".ttitle")?.focus(), 30); }, v.title != null));
    if (t === "doc") o.push(opt("eye", "Aperçu", () => all({ view: v.view ? null : "card" }), v.view === "card"));
    if (t === "image") o.push(one && opt("crop", "Modifier", () => P.openImage(ids[0])), one && !phone && opt("swatch", "Palette", () => imagePalette(ids[0])), opt("export", "Télécharger", () => ids.forEach((i) => P.done(saveCopy(item(i)!.file, item(i)!.name || "image.png")))));
    if (t === "file") o.push(opt("export", "Télécharger", () => ids.forEach((i) => P.done(saveCopy(item(i)!.file, item(i)!.name)))));
    if (t === "file" && one && !phone) o.push(opt("image", "Vignette", (r) => { const auto = async () => { try { all({ prev: await rpc("cover", { hash: v.file, name: v.name }) }); } catch (e) { P.fail(e); } }; const f = h<HTMLInputElement>("input", { type: "file", accept: "image/*", onchange: async () => { const x = await P.fileItem(f.files![0], "vignette"); if (x.type === "image") all({ prev: x.file }); } }); menu(r, [{ label: "Première page du fichier", run: auto }, { label: "Choisir une image…", run: () => f.click() }, v.prev && { label: "Retirer la vignette", run: () => all({ prev: null }) }], { side: "right" }); }));
    if (t === "swatch") o.push(one && opt("pipette", "Couleur", (r) => P.pickColor(ids[0], r)), opt("type", "Format", (r) => menu(r, ([["hex", "HEX"], ["rgb", "RGB"], ["hsl", "HSL"], ["none", "Masquer"]] as const).map(([k, n]) => ({ label: n, on: (v.fmt ?? "hex") === k, run: () => all({ fmt: k }) })), { side: "right" })), opt("caption", "Nom", () => all({ title: v.title == null ? "" : null }), v.title != null));
    if (t === "link" && v.url && !phone) o.push(one && opt("sync", "Aperçu", () => P.loadPreview(ids[0])));
    if (["image", "link", "file", "sketch", "map"].includes(t)) o.push(opt("caption", "Légende", () => caption(ids[0]), !!v.cap));
    if (!["line", "swatch", "board", "ink"].includes(t)) o.push(opt("color", "Couleur", (r) => { const k = ["note", "todo", "column", "doc", "comment", "task", "table"].includes(t) ? "color" : "strip"; P.colorPop(r, v[k], (c) => all({ [k]: c }), k === "color" ? h("div.row.pad0", null, h("button.quiet", { onclick: () => all({ color: "transparent" }) }, "Transparent"), h("button.quiet", { onclick: () => P.colorPop(r, v.strip, (c) => all({ strip: c })) }, "Bande de couleur…")) : undefined); }));
    if (t !== "line") o.push(opt("tag", "Étiquettes", (r) => P.labelPop(ids, r)), opt("smile", "Réaction", (r) => P.reactPop(r, (e) => react(ids, e))));
  }
  if (phone) {
    const card = C.node(ids[0]), write = one && !v.lock && (["note", "task", "msg"].includes(t) ? () => C.editText(ids[0]) : ["image", "sketch"].includes(t) && card ? () => emit("activate", ids[0], { clientX: -1, clientY: -1 }, card) : null);
    return tools.replaceChildren(h("div.group", null, write ? opt("pencil", "Modifier", write) : null, v.in === "unsorted" ? opt("board", "Placer", () => { const s = spot(); edit(ids.flatMap((i, n) => set(i, { in: null, o: null, x: s.x + n * 20, y: s.y + n * 20, z: topZ() + n }))); P.openSide(""); setTimeout(() => C.pick(ids), 60); }) : null,
      opt("trash", "Supprimer", () => { C.remove(ids); toast(ids.length > 1 ? `${ids.length} cartes supprimées.` : "Carte supprimée.", { label: "Annuler", run: () => emit("undo") }); }), o.filter(Boolean) as Node[], opt("copy", "Dupliquer", () => duplicate(ids)), opt("layers", tel.many ? "Terminé" : "Plusieurs", () => tel.choose(!tel.many), tel.many), opt("more", "Plus", (r) => menu(r, actions(ids)))));
  }
  tools.replaceChildren(h("div.group", null, h("small.what", null, one ? TYPE_NAMES[v.type] : `${ids.length} cartes`), o.filter(Boolean) as Node[], opt("more", "Plus", (r) => menu(r, actions(ids), { side: "right" }))), trash);
}
on("select", toolbar); on("chrome", toolbar);
async function caption(id: string) { if (!item(id)!.cap) { S.board.items.set(id, { ...item(id)!, cap: { r: 0, d: [] } }); emit("items", [id], false); } C.editText(id, "cap"); }

// --- Actions sur la sélection ---------------------------------------------------------------------------
async function duplicate(ids: string[], sync = false) {
  const over = Object.fromEntries(ids.map((i) => { const v = item(i)!; return [i, v.in ? { o: (v.o ?? 0) + 1e-3 } : { x: (v.x ?? 0) + 20, y: (v.y ?? 0) + 20, z: topZ() }]; }));
  try { const made = await send("transfer", { src: S.board.id, ids, dst: S.board.id, copy: true, set: over, sync }); setTimeout(() => C.pick(made), 40); } catch (e) { P.fail(e); }
}
function group(ids: string[]) {
  const l = ids.filter((i) => !["column", "line", "ink"].includes(item(i)!.type)).sort((a, b) => (item(a)!.y ?? 0) - (item(b)!.y ?? 0) || (item(a)!.x ?? 0) - (item(b)!.x ?? 0)); if (!l.length) return;
  const id = uid(), r = C.bounds(l)!;
  edit([{ o: "new", id, v: { type: "column", title: "", x: Math.round(r.x), y: Math.round(r.y), z: topZ() } }, ...l.flatMap((i, n) => set(i, { in: id, o: n + 1, x: null, y: null, on: null }))]); C.pick([id]);
}
function arrange(ids: string[], how: string) {
  const l = ids.map((id) => ({ id, r: C.rect(id)! })).filter((x) => x.r && !item(x.id)!.in), b = C.bounds(l.map((x) => x.id))!, ops: Op[] = [];
  if (how === "grid") { const cols = Math.ceil(Math.sqrt(l.length)), w = Math.max(...l.map((x) => x.r.w)), hs = Array(cols).fill(b.y); l.sort((p, q) => p.r.y - q.r.y || p.r.x - q.r.x).forEach((x) => { const c = hs.indexOf(Math.min(...hs)); ops.push(...set(x.id, { x: Math.round(b.x + c * (w + 20)), y: Math.round(hs[c]) })); hs[c] += x.r.h + 20; }); }
  else if (how === "h" || how === "v") { const [p, s] = how === "h" ? (["x", "w"] as const) : (["y", "h"] as const); l.sort((a, c) => a.r[p] - c.r[p]); const gap = ((how === "h" ? b.w : b.h) - l.reduce((n, x) => n + x.r[s], 0)) / (l.length - 1); let q = b[p]; for (const x of l) { ops.push(...set(x.id, { [p]: Math.round(q) })); q += x.r[s] + gap; } }
  else for (const { id, r } of l) ops.push(...set(id, how === "left" ? { x: b.x } : how === "right" ? { x: Math.round(b.x + b.w - r.w) } : how === "center" ? { x: Math.round(b.x + (b.w - r.w) / 2) } : how === "top" ? { y: b.y } : how === "middle" ? { y: Math.round(b.y + (b.h - r.h) / 2) } : { y: Math.round(b.y + b.h - r.h) }));
  edit(ops);
}
function connect(ids: string[]) { const l = ids.filter((i) => item(i)!.type !== "line").sort((a, b) => C.rect(a)!.x - C.rect(b)!.x || C.rect(a)!.y - C.rect(b)!.y); edit(l.slice(1).map((b, i) => ({ o: "new", id: uid(), v: { type: "line", a: { id: l[i], x: 0, y: 0 }, b: { id: b, x: 0, y: 0 } } }))); }
/** Les couleurs d'une image deviennent des cartes, dessous ou à la suite dans sa colonne. */
async function imagePalette(id: string) {
  const v = item(id)!; let l: string[];
  try { l = await rpc("palette", { hash: v.file, rot: v.rot ?? 0, crop: v.crop }); } catch (e) { return P.fail(e); }
  const r = C.rect(id); if (!item(id) || !r || !l.length) return;
  const cols = 3, gap = 10, w = Math.max(90, Math.round((r.w - gap * (cols - 1)) / cols)), grp = uid(), made = l.map(() => uid()), at = kids(v.in ?? "").indexOf(id) + 1;
  const o = v.in ? orderAt(v.in, at) : 0, next = v.in ? orderAt(v.in, at + 1) : 0, step = v.in && kids(v.in)[at] ? (next - (item(id)!.o ?? 0)) / 100 : 1e-3, z = topZ();
  // Sous l'image, plus bas si la place est prise.
  const span = { w: w * cols + gap * (cols - 1), h: Math.ceil(l.length / cols) * (60 + gap) - gap }, near = v.in ? [] : kids("").filter((i) => i !== id && item(i)!.type !== "line").map((i) => C.rect(i)!);
  let top = r.y + r.h + gap; for (let hit; (hit = near.find((q) => q.x < r.x + span.w && q.x + q.w > r.x && q.y < top + span.h && q.y + q.h > top)); ) top = hit.y + hit.h + gap;
  edit(l.map((hex, i): Op => ({ o: "new", id: made[i], v: { type: "swatch", hex, ...(v.in ? { in: v.in, o: o + i * Math.min(step, 1e-3), h: 44 } : { x: Math.round(r.x + (i % cols) * (w + gap)), y: Math.round(top + Math.floor(i / cols) * (60 + gap)), w, h: 60, z, grp }) } })));
  C.pick(made);
}
const pair = (ids: string[]) => { const l = ids.filter((i) => item(i) && !item(i)!.in), grp = uid(); if (l.length < 2) return; edit(l.flatMap((i) => set(i, { grp }))); toast(`${l.length} cartes groupées. Clique encore sur l'une d'elles pour la prendre seule.`); };
const unpair = (ids: string[]) => edit(ids.filter((i) => item(i)?.grp).flatMap((i) => set(i, { grp: null })));
const layer = (ids: string[], up: boolean) => { const z = kids("").map((i) => item(i)!.z ?? 0); edit(ids.flatMap((i, n) => set(i, { z: up ? Math.max(0, ...z) + 1 + n : Math.min(0, ...z) - 1 - n }))); };
function actions(ids: string[]): Entry[] {
  const v = item(ids[0])!, one = ids.length === 1, ro = readOnly(), i = (n: Icon) => icon(n, 16), locked = !!v.lock, b = one && v.type === "board", many = ids.length > 1;
  const loose = ids.filter((x) => !item(x)!.in && item(x)!.type !== "line").length > 1;
  if (ro) return [b && { icon: i("external"), label: "Ouvrir", run: () => open(v.ref) }, { icon: i("copy"), label: "Copier", key: "⌘C", run: () => clip(ids, false) }];
  return [
    b && { icon: i("external"), label: "Ouvrir", run: () => open(v.ref) }, one && v.type === "doc" && { icon: i("external"), label: "Ouvrir", run: () => P.openDoc(ids[0]) }, one && (b || v.type === "doc") && { icon: i("pencil"), label: "Renommer", run: () => renameCard(ids[0]) }, "-",
    { icon: i("copy"), label: "Copier", key: "⌘C", run: () => clip(ids, false) }, { label: "Couper", key: "⌘X", run: () => clip(ids, true) }, { icon: i("copy"), label: "Dupliquer", key: "⌘D", run: () => duplicate(ids) }, ids.every((x) => item(x)!.type === "note") && { icon: i("sync"), label: "Dupliquer en note synchronisée", run: () => duplicate(ids, true) }, { icon: i("move"), label: "Déplacer vers un tableau…", run: () => chooseBoard((r) => C.moveTo(ids, r)) }, "-",
    one && v.type === "note" && { icon: i("doc"), label: "Convertir en document", run: () => { const t = plain(v.text).split("\n")[0].slice(0, 60); edit(set(ids[0], { type: "doc", title: t, w: null, sync: null })); } },
    one && v.type === "doc" && { icon: i("note"), label: "Convertir en note", run: () => edit(set(ids[0], { type: "note", title: null, view: null, w: null })) },
    one && v.type === "note" && !v.sync && { icon: i("todo"), label: "Convertir en liste de tâches", run: () => { const n = noteToTasks(ids[0]); if (n) C.pick([n]); } },
    one && v.type === "todo" && { icon: i("note"), label: "Convertir en note", run: () => { const n = tasksToNote(ids[0]); if (n) C.pick([n]); } },
    b && !v.sc && { icon: i("shortcut"), label: "Créer un raccourci", run: () => create(uid(), { type: "board", ref: v.ref, sc: true, ...(v.in ? { in: v.in, o: (v.o ?? 0) + 1e-3 } : { x: v.x + 140, y: v.y, z: topZ() }) }) },
    b && v.sc && { icon: i("copy"), label: "Dupliquer le tableau d'origine", run: async () => create(uid(), { type: "board", ref: await rpc("new_board", { from: v.ref }), ...spot(120) }) },
    b && !v.sc && { icon: i("template"), label: S.board.infos[v.ref]?.tpl ? "Redevenir un tableau normal" : "Transformer en modèle", run: () => { const on_ = !S.board.infos[v.ref]?.tpl; S.board.infos[v.ref] = { ...S.board.infos[v.ref], tpl: on_ || undefined }; edit([{ b: v.ref, o: "meta", k: "tpl", v: on_ || null }]); emit("items", ids, false); } },
    many && { icon: i("column"), label: "Regrouper en colonne", run: () => group(ids) }, loose && { icon: i("line"), label: "Relier par des lignes", key: "⌘K", run: () => connect(ids) },
    ids.filter((x) => !item(x)!.in).length > 1 && !(v.grp && ids.every((x) => item(x)!.grp === v.grp)) && { icon: i("layers"), label: "Grouper", key: "⌘G", run: () => pair(ids) }, ids.some((x) => item(x)!.grp) && { icon: i("layers"), label: "Dissocier", key: "⌘⇧G", run: () => unpair(ids) },
    loose && { icon: i("left"), label: "Aligner et répartir…", run: () => menu({ x: innerWidth / 2 - 100, y: innerHeight / 3 }, ([["left", "Aligner à gauche"], ["center", "Centrer horizontalement"], ["right", "Aligner à droite"], ["top", "Aligner en haut"], ["middle", "Centrer verticalement"], ["bottom", "Aligner en bas"], ["h", "Répartir en largeur"], ["v", "Répartir en hauteur"], ["grid", "Ranger en grille"]] as const).map(([k, n]) => ({ label: n, run: () => arrange(ids, k) }))) },
    !v.in && { icon: i("layers"), label: "Premier plan", key: "⌘⇧↑", run: () => layer(ids, true) }, !v.in && { label: "Arrière-plan", key: "⌘⇧↓", run: () => layer(ids, false) },
    { icon: i(locked ? "unlock" : "lock"), label: locked ? "Déverrouiller" : "Verrouiller la position", run: () => edit(ids.flatMap((x) => set(x, { lock: locked ? null : true }))) }, "-",
    { icon: i("trash"), label: "Mettre à la corbeille", key: "⌫", danger: true, run: () => C.remove(ids) }];
}
function chooseBoard(pick: (id: string) => void) {
  import("./dom").then(({ modal }) => {
    const q = h<HTMLInputElement>("input.q", { placeholder: "Vers quel tableau ?" }), out = h("div.results"), m = modal("search", [h("div.row.qrow", null, icon("move"), q), out]);
    const go = async () => { const r = await rpc("search", { q: q.value }); out.replaceChildren(...r.boards.filter((b: any) => b.id !== S.board.id).map((b: any) => h("button.res", { onclick: () => { m.close(); pick(b.id); } }, h("span.mini", { "data-color": b.color ?? "bleu" }, icon((b.icon ?? "board") as Icon, 16)), h("span", null, h("b", null, b.title || "Sans titre"))))); };
    q.oninput = go; q.onkeydown = (e) => { if (e.key === "Enter") out.querySelector<HTMLElement>(".res")?.click(); }; q.focus(); go();
  });
}

on("activate", (id: string, e: MouseEvent, t: HTMLElement) => {
  const v = item(id); if (!v) return;
  if (v.type === "board") return t.closest("[data-rename]") && !readOnly() ? renameCard(id) : open(v.ref);
  if (v.type === "doc") return t.closest("[data-rename]") && !readOnly() ? renameCard(id) : P.openDoc(id);
  if (v.type === "image" && !t.closest(".cap")) return P.openImage(id);
  if (readOnly()) return;
  if (v.type === "sketch") return P.openSketch(id);
  if (v.type === "swatch") return P.pickColor(id, C.node(id)!.getBoundingClientRect());
  if (v.type === "msg" && v.by !== S.me.id) return toast("Seul l'auteur d'un commentaire peut le modifier.");
  const k = t.closest<HTMLElement>("[data-edit]")?.dataset.edit ?? (["note", "task", "msg"].includes(v.type) ? "text" : null);
  if (k) C.editText(id, k as any, { x: e.clientX, y: e.clientY });
});
on("copies", async (id: string, el: HTMLElement) => { const l = await rpc("copies", { b: S.board.id, id }); menu(el.getBoundingClientRect(), l.length ? l.map((c: any) => ({ icon: icon("note", 16), label: `Dans « ${c.title || "Sans titre"} »`, run: () => open(c.b, c.item) })) : [{ label: "Aucune autre copie", run: () => {} }]); });
on("toast", toast); on("devices", openDevices);
for (const k of ["undo", "redo"]) on(k, async () => { await C.stopEdit(); const b: string[] = await send(k); if (b.length && !b.includes(S.board.id)) toast(k === "undo" ? "Annulé dans un autre tableau." : "Rétabli dans un autre tableau."); });

addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement; if (t.closest("input,textarea,.ProseMirror") || e.defaultPrevented) return;
  e.preventDefault(); if (S.presenting || t.closest(".modal,.pop")) return;
  const p = { x: e.clientX, y: e.clientY }, line = t.closest("[data-line]")?.getAttribute("data-line") ?? (t as any).dataset?.tag, id = line ?? t.closest<HTMLElement>(".card")?.dataset.id;
  if (id && item(id)) { if (!S.sel.has(id)) C.pick(C.pack(id)); return void menu(p, actions([...S.sel])); }
  if (!C.stage.contains(t) || readOnly()) return;
  const w = C.toWorld(p.x, p.y), mk = (k: Tool) => ({ icon: icon(k.ic, 16), label: k.name === "Comment." ? "Commentaire" : k.name, run: () => create(uid(), { ...blank(k.t), x: C.snap(w.x), y: C.snap(w.y), z: topZ() }) });
  menu(p, [{ icon: icon("plus", 16), label: "Créer…", run: () => menu(p, [...TOOLS.filter((x) => x.t !== "line"), ...MORE].map(mk)) }, { label: "Coller", key: "⌘V", run: async () => { try { pasteText(await navigator.clipboard.readText(), w); } catch { toast("Utilise le raccourci pour coller."); } } }, { label: "Tout sélectionner", key: "⌘A", run: () => C.pick(kids("")) }, "-", { label: "Voir tout le tableau", key: "⇧1", run: () => C.fit() }, { icon: icon("undo", 16), label: "Versions de ce tableau", run: openVersions }, S.board.id !== S.home && { icon: icon("template", 16), label: "Partir d'un modèle…", run: () => P.templatesFor(C.stage) }]);
});

// --- Presse-papiers ----------------------------------------------------------------------------------------
let clipboard: { b: string; ids: string[]; cut: boolean; text: string } | null = null;
function textOf(ids: string[]): string { return ids.map((i) => { const v = item(i)!; return [v.title, plain(v.text), v.url, v.hex, ...(kids(i).length ? [textOf(kids(i))] : [])].filter(Boolean).join("\n"); }).filter(Boolean).join("\n\n"); }
function clip(ids: string[], cut: boolean, e?: ClipboardEvent) {
  const text = textOf(ids) || " "; clipboard = { b: S.board.id, ids, cut: cut && !readOnly(), text };
  if (e) { e.clipboardData!.setData("text/plain", text); e.preventDefault(); } else copyText(text);
  if (clipboard.cut) ids.forEach((i) => C.node(i)?.classList.add("lifted"));
}
const typing = () => { const a = document.activeElement as HTMLElement; return !!a && (a.matches("input,textarea,select") || a.isContentEditable); };
for (const ev of ["copy", "cut"] as const) addEventListener(ev, (e) => {
  if (typing() || document.querySelector(".veil")) return;
  const c = table.copy(); if (c !== null) { e.clipboardData!.setData("text/plain", c); e.preventDefault(); if (ev === "cut") table.eachCell(({ v: _, ...x }) => x); return; }
  if (S.sel.size && !getSelection()?.toString()) clip([...S.sel], ev === "cut", e);
});
let mouse = { x: innerWidth / 2, y: innerHeight / 2 }; addEventListener("pointermove", (e) => { mouse = { x: e.clientX, y: e.clientY }; }, { passive: true });
const target = () => { const r = C.stage.getBoundingClientRect(); return mouse.x > r.left && mouse.x < r.right && mouse.y > r.top && mouse.y < r.bottom ? C.toWorld(mouse.x, mouse.y) : (() => { const s = spot(); return { x: s.x, y: s.y }; })(); };
async function pasteCards(p: { x: number; y: number }) {
  const c = clipboard!, src = c.b === S.board.id ? S.board.items : new Map(Object.entries((await rpc("items", { b: c.b, ids: c.ids })) as Record<string, Item>)), l = c.ids.filter((i) => src.get(i)); if (!l.length) return;
  const x0 = Math.min(...l.map((i) => src.get(i)!.x ?? 0)), y0 = Math.min(...l.map((i) => src.get(i)!.y ?? 0)), col = S.sel.size === 1 && item([...S.sel][0])?.type === "column" && !c.ids.includes([...S.sel][0]) ? [...S.sel][0] : null;
  const over = Object.fromEntries(l.map((i, n) => { const v = src.get(i)!; if (col && v.type !== "column") return [i, { in: col, o: orderAt(col, 1e9) + n, x: null, y: null, on: null }]; if (v.type === "line") return [i, {}]; return [i, { x: C.snap(p.x + (v.x ?? n * 20) - x0), y: C.snap(p.y + (v.y ?? n * 60) - y0), z: topZ() + n, in: v.type === "task" ? "unsorted" : null, on: null, ...(v.type === "task" ? { type: "note" } : {}) }]; }));
  const same = c.cut && c.b === S.board.id;
  try {
    if (same) { edit(l.flatMap((i) => set(i, over[i] as Item))); C.pick(l); } else { const made = await send("transfer", { src: c.b, ids: l, dst: S.board.id, copy: !c.cut, set: over }); setTimeout(() => C.pick(made), 40); }
    if (c.cut) clipboard = null;
  } catch (e) { P.fail(e); }
}
function pasteText(t: string, p = target()) {
  if (readOnly()) return; const s = t.trim();
  if (clipboard && t.trim() === clipboard.text.trim()) return void pasteCards(p);
  if (!s) return; const at_ = { x: C.snap(p.x), y: C.snap(p.y), z: topZ() }, id = uid();
  if (P.inviteIn(s)) return P.openJoin(s);
  if (/^https?:\/\/\S+$/.test(s)) { edit([{ o: "new", id, v: { type: "link", url: s, ...at_ } }]); C.pick([id]); if (S.settings.previews) P.loadPreview(id); return; }
  if (/^#[\da-f]{6}$/i.test(s)) { if (S.sel.size === 1 && item([...S.sel][0])!.type === "swatch") return void edit(set([...S.sel][0], { hex: s.toLowerCase() })); edit([{ o: "new", id, v: { type: "swatch", hex: s.toLowerCase(), title: "", ...at_ } }]); return C.pick([id]); }
  if (s.includes("\t") && s.split("\n").every((l) => l.includes("\t"))) { const g = s.split("\n").map((l) => l.replace(/\r$/, "").split("\t")), v = table.newTable(g.length, Math.max(...g.map((r) => r.length))), R = table.axis(v, "r:"), K = table.axis(v, "k:"); g.forEach((r, i) => r.forEach((x, j) => { if (x) v[`c:${R[i].id}:${K[j].id}`] = { v: x }; })); edit([{ o: "new", id, v: { ...v, ...at_ } }]); return C.pick([id]); }
  edit([{ o: "new", id, v: { type: "note", text: { r: 0, d: [[s.replace(/\r/g, "") + "\n", {}]] }, ...at_ } }]); C.pick([id]);
}
addEventListener("paste", (e) => {
  if (typing() || document.querySelector(".veil") || S.presenting) return; e.preventDefault();
  const files = [...e.clipboardData!.files], t = e.clipboardData!.getData("text/plain");
  if (table.cell && t) return table.paste(t);
  if (files.length) return void addFiles(files, target()); pasteText(t);
});
addEventListener("dragover", (e) => { e.preventDefault(); if (!readOnly()) C.findDrop(e.clientX, e.clientY, ["image"], new Set()); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) C.endDrop(); });
addEventListener("drop", (e) => {
  e.preventDefault(); const d = C.findDrop(e.clientX, e.clientY, ["image"], new Set()); C.endDrop(); if (readOnly()) return;
  const files = [...e.dataTransfer!.files], p = C.toWorld(e.clientX, e.clientY);
  if (files.length) return void addFiles(files, p, d.kind === "slot" ? d : undefined);
  pasteText(e.dataTransfer!.getData("text/uri-list").split("\n")[0] || e.dataTransfer!.getData("text/plain"), p);
});

// --- Clavier --------------------------------------------------------------------------------------------------
addEventListener("keydown", (e) => {
  const m = mod(e), k = e.key, low = k.toLowerCase();
  if (S.presenting) return presentKey(e);
  if (m && low === "f") { e.preventDefault(); if (!document.querySelector(".modal.search")) P.openSearch(); return; }
  if (m && e.shiftKey && low === "d") { e.preventDefault(); return dark(); }
  if (m && e.shiftKey && (k === "<" || k === "," || k === ">" || k === ".") && !current) { e.preventDefault(); return saveSettings({ scale: clamp((S.settings.scale ?? 1) + (k === "<" || k === "," ? -0.1 : 0.1), 0.7, 1.6) }); }
  if (document.querySelector(".veil") || typing()) return;
  if (m && low === "k" && S.sel.size < 2) { e.preventDefault(); return P.openSearch(); }
  if (table.key(e)) return;
  const ids = [...S.sel], one = ids.length === 1 ? item(ids[0]) : null; let hit = true;
  if (m && low === "z") emit(e.shiftKey ? "redo" : "undo"); else if (m && low === "y") emit("redo");
  else if (m && low === "a") C.pick(kids("")); else if (m && low === "d" && ids.length) duplicate(ids);
  else if (m && k === "[") goBack(); else if (m && k === "]") goFwd(); else if (m && low === "u") goUp();
  else if (m && low === "g" && ids.length) { if (!readOnly()) e.shiftKey ? unpair(ids) : pair(ids); }
  else if (m && low === "k" && ids.length > 1) connect(ids); else if (m && k === "Enter" && ids.length) C.another(ids[ids.length - 1]);
  else if (m && e.shiftKey && k === "ArrowUp" && ids.length) layer(ids, true); else if (m && e.shiftKey && k === "ArrowDown" && ids.length) layer(ids, false);
  else if (m && (k === "=" || k === "+")) C.zoomAt(S.view.z * 1.25, undefined, undefined, true); else if (m && k === "-") C.zoomAt(S.view.z / 1.25, undefined, undefined, true); else if (m && k === "0") C.zoomAt(1, undefined, undefined, true);
  else if (m) hit = false;
  else if (k === " ") C.setSpace(true); else if (k === "Escape") C.pick([]); else if ((k === "Backspace" || k === "Delete") && ids.length) C.remove(ids);
  else if (k === "Enter" && one) { const n = C.node(ids[0]); if (n) emit("activate", ids[0], { clientX: -1, clientY: -1 }, n); }
  else if (e.shiftKey && low === "d") P.drawOnBoard(); else if (e.code === "Digit1" && e.shiftKey) C.fit();
  else if (/^Arrow/.test(k) && ids.length && !readOnly()) { const d = e.shiftKey ? 50 : 10, dx = k === "ArrowLeft" ? -d : k === "ArrowRight" ? d : 0, dy = k === "ArrowUp" ? -d : k === "ArrowDown" ? d : 0; edit(ids.filter((i) => !item(i)!.in && !item(i)!.lock && item(i)!.type !== "line").flatMap((i) => set(i, dx ? { x: (item(i)!.x ?? 0) + dx } : { y: (item(i)!.y ?? 0) + dy }))); }
  else if (low === "t" && !ids.length && !e.altKey) openTasks();
  else if (low === "z" && !ids.length) (S.view.z < 0.99 ? C.zoomAt(1, mouse.x, mouse.y, true) : C.fit());
  else if (one && k.length === 1 && !e.altKey && one.type === "image") { caption(ids[0]); hit = false; }
  else if (one && k.length === 1 && !e.altKey && one.type === "line") C.editLabel(ids[0], k);
  else if (one && k.length === 1 && !e.altKey && (one.type === "note" || one.type === "task")) { C.editText(ids[0]); hit = false; }
  else if (k === "Tab" && one?.type === "task") edit(set(ids[0], { ind: clamp((one.ind ?? 0) + (e.shiftKey ? -1 : 1), 0, 5) || null }));
  else hit = false;
  if (hit) e.preventDefault();
});
addEventListener("keyup", (e) => { if (e.key === " ") C.setSpace(false); }); addEventListener("blur", () => C.setSpace(false));
function shortcuts() {
  const G: [string, [string, string][]][] = [["Essentiel", [["Créer une note", "Double-clic"], ["Modifier une carte", "Double-clic"], ["Déplacer une carte", "Glisser"], ["Ajouter à la suite", "⌘Entrée"], ["Parcourir le tableau", "Espace + glisser"], ["Zoomer / tout voir", "Z"], ["Rechercher ou agir", "⌘K"], ["Mes tâches", "T"], ["Annuler / rétablir", "⌘Z, ⌘⇧Z"], ["Dupliquer", "⌥ + glisser"], ["Relier la sélection", "⌘K"], ["Grouper, dissocier", "⌘G, ⌘⇧G"], ["Décaler", "Flèches (⇧ : plus)"], ["Plans avant / arrière", "⌘⇧↑, ⌘⇧↓"]]], ["Texte", [["Gras, italique, souligné", "⌘B, ⌘I, ⌘U"], ["Barré, surligné", "⌘⇧X, ⌘J"], ["Titres", "⌘⇧1, ⌘⇧2"], ["Listes", "⌘⇧U, ⌘⇧O"], ["Au clavier", "#, -, 1., [ ], >, ``` puis espace"], ["Mentionner", "@"]]], ["Tableur", [["Formule", "="], ["Ajouter ligne ou colonne", "⌥ + flèche"], ["Aller au bout", "⌘ + flèche"], ["Étendre", "⇧ + flèche"]]], ["Dessin", [["Commencer", "⇧D"], ["Stylo, gomme", "D, E"], ["Ligne, flèche, rectangle", "L, F, R"], ["Ellipse, triangle, étoile", "O, T, S"], ["Forme pleine", "P"], ["Carré, cercle, ligne droite", "⇧ + glisser"], ["Couleur précédente", "X"], ["Épaisseur", "1 à 4"], ["Terminer", "Échap"]]], ["Navigation", [["Précédent / suivant", "⌘[, ⌘]"], ["Tableau parent", "⌘U"], ["Mode sombre", "⌘⇧D"], ["Taille de l'interface", "⌘⇧<, ⌘⇧>"]]]];
  import("./dom").then(({ modal }) => modal("keys", [h("h3", null, "Raccourcis clavier"), h("div.cols", null, G.map(([t, l]) => h("section", null, h("h4", null, t), l.map(([a, b]) => h("div.row", null, h("span", null, a), h("kbd", null, b.replace(/⌘/g, /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+")))))))]));
}

// --- Actions de la recherche ----------------------------------------------------------------------------------------
const away = () => S.board.id !== S.home, write = () => !readOnly();
ACTIONS.push(
  { label: "Mes tâches", icon: "todo", key: "T", words: "agenda échéances à faire", run: openTasks },
  { label: "Aller à l'accueil", icon: "home", words: "maison début", when: away, run: () => open(S.home) },
  { label: "Nouveau tableau ici", icon: "board", words: "créer projet", when: write, run: () => create(uid(), { type: "board", ...spot(120) }) },
  { label: "Nouvelle note ici", icon: "note", words: "créer écrire texte", when: write, run: () => create(uid(), { type: "note", text: "", ...spot() }) },
  { label: "Ouvrir « À trier »", icon: "unsorted", words: "idées boîte", run: () => { if (P.sideMode() !== "unsorted") P.openSide("unsorted"); } },
  { label: "Voir tout le tableau", icon: "eye", key: "⇧1", words: "zoom cadrer ensemble", run: () => C.fit() },
  { label: "Partager ce tableau", icon: "share", words: "inviter collaborateur", when: away, run: () => P.openShare() },
  { label: "Présenter", icon: "present", words: "plein écran diaporama", when: away, run: () => present(true) },
  { label: "Exporter ce tableau", icon: "export", words: "pdf png word markdown image", when: away, run: () => P.exportMenu(new DOMRect(innerWidth / 2 - 130, 70, 0, 0)) },
  { label: "Versions de ce tableau", icon: "undo", words: "historique avant restaurer récupérer", run: openVersions },
  { label: "Archiver ce tableau dans un fichier", icon: "archive", words: "sauvegarder copie export", when: away, run: () => saveArchive() },
  { label: "Tout sauvegarder dans une archive", icon: "archive", words: "sauvegarde copie backup", run: () => saveArchive(S.home) },
  { label: "Restaurer une sauvegarde", icon: "archive", words: "recuperer copie disque backup", run: async () => openRestore(await rpc("backup")) },
  { label: "Ouvrir une archive", icon: "archive", words: "importer creanote", run: chooseArchive },
  { label: "Mode sombre ou clair", icon: "moon", key: "⌘⇧D", words: "thème nuit apparence", run: () => dark() },
  { label: "Afficher ou masquer la mini-carte", icon: "map", words: "plan", run: toggleMinimap },
  { label: "Claude", icon: "wand", words: "ia dessiner storyboard", run: () => P.openClaude() },
  { label: "Réglages", icon: "settings", words: "préférences nom couleur", run: () => P.openSettings() },
  { label: "Mes appareils", icon: "phone", words: "téléphone iphone synchroniser relier mobile", run: () => openDevices() },
  { label: "Capturer depuis le navigateur", icon: "globe", words: "extension chrome dia web image page clipper", run: () => openBrowser() },
  { label: "Raccourcis clavier", icon: "more", words: "touches aide", run: shortcuts },
  { label: "Nouveautés", icon: "bulb", words: "quoi de neuf aide", run: openNews },
);

if (phone) ACTIONS.splice(0, ACTIONS.length, ...ACTIONS.filter((a) => !/Export|rchive|sauvegarde|Claude|navigateur|Mes appareils|Raccourcis|mini-carte|Nouveautés|Partager|Réglages/.test(a.label)), { label: "Réglages", icon: "settings", words: "préférences nom couleur place", run: tel.openSettings });

// --- Présentation -----------------------------------------------------------------------------------------------------
let stops: string[] = [], stopAt = -1;
function present(on_: boolean) {
  S.presenting = on_; document.body.classList.toggle("presenting", on_); show.hidden = !on_; C.pick([]);
  if (on_) { document.documentElement.requestFullscreen?.().catch(() => {}); stops = kids("").filter((i) => !["line", "ink"].includes(item(i)!.type)).sort((a, b) => { const p = C.rect(a)!, q = C.rect(b)!; return Math.floor(p.y / 200) - Math.floor(q.y / 200) || p.x - q.x; }); stopAt = -1; } else if (document.fullscreenElement) document.exitFullscreen();
  setTimeout(() => C.fit(), 60); showBar(); if (!on_) { chrome(); toolbar(); }
}
const showBar = () => show.replaceChildren(h("button", { title: "Précédent", onclick: () => stop_(-1) }, icon("back")), h("span", null, stopAt < 0 ? S.board.meta.title || "Sans titre" : `${stopAt + 1} / ${stops.length}`), h("button", { title: "Suivant", onclick: () => stop_(1) }, icon("next")), h("button", { title: "Quitter", onclick: () => present(false) }, icon("x")));
function stop_(d: number) { stopAt = clamp(stopAt + d, -1, stops.length - 1); stopAt < 0 ? C.fit() : C.fit([stops[stopAt]], true, 2); showBar(); }
function presentKey(e: KeyboardEvent) { if (e.key === "Escape") present(false); else if (["ArrowRight", " ", "PageDown"].includes(e.key)) stop_(1); else if (["ArrowLeft", "PageUp"].includes(e.key)) stop_(-1); else return; e.preventDefault(); }
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && S.presenting) present(false); });

// --- Zoom, texte, tableau vide ---------------------------------------------------------------------------------------------
on("view", () => zoom.replaceChildren(h("button", { title: "Dézoomer", onclick: () => C.zoomAt(S.view.z / 1.25, undefined, undefined, true) }, icon("minus", 15)), h("button.pct", { title: "Voir tout le tableau", onclick: () => C.fit() }, `${Math.round(S.view.z * 100)} %`), h("button", { title: "Zoomer", onclick: () => C.zoomAt(S.view.z * 1.25, undefined, undefined, true) }, icon("plus", 15))));
on("caret", (l: Live | null) => { textHost.replaceChildren(...(l && l.id !== "" && !l.el.closest(".modal,.pop") ? [P.textBar(l)] : [])); });
const empty = h("div.blank"); C.stage.append(empty);
on("items", () => blankState()); on("chrome", () => blankState());
function blankState() {
  const none = !!S.board && !kids("").length && !readOnly(); empty.hidden = !none; if (!none) return;
  empty.replaceChildren(h("p", null, S.board.id === S.home ? "Ton accueil est vide. Crée un tableau par projet." : "Double-clique n'importe où pour écrire une note."), h("div.row.ctl", null, h("button.primary", { onclick: () => create(uid(), { ...blank(S.board.id === S.home ? "board" : "note"), ...spot(S.board.id === S.home ? 120 : 260) }) }, S.board.id === S.home ? "Créer un tableau" : "Écrire une note"), S.board.id === S.home ? h("button.quiet", { onclick: () => P.openJoin() }, "Rejoindre un projet") : h("button.quiet", { onclick: () => P.templatesFor(C.stage) }, "Partir d'un modèle")));
}

// --- Présence des autres ------------------------------------------------------------------------------------------------------
type Peer = { u: string; n: string; c: string; b: string; x: number; y: number; d?: [string[], number, number] | null; seen: number };
const peers = new Map<string, Peer>();
let mine: any = {}, last = 0, wait: any = 0, moving: any = null;
/** Les positions ne partent que si quelqu'un d'autre est là, douze fois par seconde au plus. */
function presence(hello = false) {
  if (!S.board?.project || S.board.role === null) return;
  if (!hello && !peers.size) return;
  const go = () => { last = Date.now(); wait = 0; rpc("presence", { project: S.board.project, p: { u: S.me.id, n: S.me.name, c: S.me.color, b: S.board.id, ...mine, d: moving } }).catch(() => {}); };
  if (hello) return go(); if (!wait) wait = setTimeout(go, Math.max(0, 80 - (Date.now() - last)));
}
C.stage.addEventListener("pointermove", (e) => { const p = C.toWorld(e.clientX, e.clientY); mine = { x: Math.round(p.x), y: Math.round(p.y) }; presence(); }, { passive: true });
on("drag", (ids: string[] | null, dx: number, dy: number) => { moving = ids && ids.length < 40 ? [ids, Math.round(dx), Math.round(dy)] : null; presence(); });
setInterval(() => { presence(true); const t = Date.now(); let gone = false; for (const [k, p] of peers) if (t - p.seen > 45000) { peers.delete(k); gone = true; } if (gone) { drawPeers(); chrome(); } }, 20000);
let ghosted: HTMLElement[] = [];
function drawPeers() {
  const l = [...peers.values()].filter((p) => p.b === S.board?.id && p.x !== undefined);
  C.cursors.replaceChildren(...l.map((p) => { const el = h("div.cursor", { style: { "--c": p.c || "#888" } }, icon("pointer", 18), h("span", null, p.n || "Sans nom")); el.style.transform = `translate(${p.x}px, ${p.y}px) scale(calc(1 / var(--z)))`; return el; }));
  ghosted.forEach((g) => { const v = item(g.dataset.id!); if (v && !v.in) g.style.transform = `translate(${v.x ?? 0}px, ${v.y ?? 0}px)`; g.style.outline = ""; }); ghosted = [];
  for (const p of l) if (p.d) for (const i of p.d[0]) { const g = C.node(i), v = item(i); if (g && v && !v.in && !S.sel.has(i)) { g.style.transform = `translate(${(v.x ?? 0) + p.d[1]}px, ${(v.y ?? 0) + p.d[2]}px)`; g.style.outline = `2px solid ${p.c}`; ghosted.push(g); } }
}
function hear(p: Peer) {
  if (!p?.u || p.u === S.me.id) return; const was = peers.get(p.u), fresh = !was, changed = was?.b !== p.b || was.n !== p.n || was.c !== p.c; peers.set(p.u, { ...p, seen: Date.now() });
  if (fresh) presence(true); drawPeers(); if (changed) chrome();
}

// --- Réglages et événements du cœur ------------------------------------------------------------------------------------------------
const wide = matchMedia("(prefers-color-scheme: dark)");
function look() { const t = S.settings.theme ?? "auto"; document.documentElement.dataset.theme = t === "auto" ? (wide.matches ? "dark" : "light") : t; paint(S.me.color); if (phone) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--chrome").trim()); if (native) nativeZoom(S.settings.scale ?? 1); else document.documentElement.style.setProperty("--ui", String(S.settings.scale ?? 1)); }
const dark = () => saveSettings({ theme: document.documentElement.dataset.theme === "dark" ? "light" : "dark" });
on("settings", look); wide.addEventListener("change", look);
const states = new Map<string, string>();
/** Projets dont le manque de place a déjà été signalé. */
const full = new Set<string>();
const stateOf = () => (S.board.gone ? "removed" : states.get(S.board.sync ?? "") ?? "");
let account = "";
/** Un autre de mes appareils a changé la place, la clé ou les droits d'un tableau : on relit sans bouger la vue. */
async function recheck() {
  const id = S.board?.id; if (!id) return;
  const b = await rpc("open", { id }).catch(() => null); if (!b) return void open(S.home); if (S.board.id !== id) return;
  for (const k of ["project", "sync", "root", "role", "gone", "members", "path"] as const) (S.board as any)[k] = b[k];
  Object.assign(S.board.infos, b.infos); status = stateOf(); emit("items", [...S.board.items.keys()], true); chrome(); toolbar();
}
listen((e) => {
  if (e.t === "change") remoteChange(e);
  else if (e.t === "boards" && S.board) {
    let mineToo = false; const hit = [...S.board.items].filter(([, v]) => v.ref && e.infos[v.ref] && JSON.stringify(e.infos[v.ref]) !== JSON.stringify(S.board.infos[v.ref])).map(([i]) => i);
    for (const [k, v] of Object.entries<any>(e.infos)) { S.board.infos[k] = v; const p = S.board.path.find((x) => x.id === k); if (p && v.title !== undefined && p.title !== v.title) { p.title = v.title; mineToo = true; } }
    if (hit.length && !document.querySelector(".rename")) emit("items", hit, true); if (mineToo && !document.querySelector(".rename")) chrome();
  }
  // Quelqu'un a été retiré : le projet continue sous une autre clé, sans rien changer à l'écran.
  else if (e.t === "moved") { if (e.from === account) account = e.to; if (S.board?.sync === e.from) S.board.sync = e.to; if (S.board?.project === e.from) { S.board.project = e.to; peers.clear(); drawPeers(); } status = S.board ? stateOf() : ""; chrome(); }
  else if (e.t === "me") { S.me = e.me; emit("me"); }
  else if (e.t === "labels") { S.labels = e.labels; if (S.board) emit("items", [...S.board.items.keys()], true); }
  else if (e.t === "projects") recheck();
  // La nouvelle clé d'un projet arrive au téléphone par le compte, juste après la fermeture de l'ancienne salle.
  else if (phone && e.t === "sync" && e.status === "removed") { if (e.project === account) tel.removed(); else setTimeout(recheck, 6000); }
  else if (e.t === "sync") { states.set(e.project, e.status); if (e.project === S.board?.sync) { if (e.status === "removed") { S.board.gone = true; peers.clear(); drawPeers(); toast("Tu n'as plus accès à ce projet. Ta copie reste sur ce Mac, sans se mettre à jour."); } status = e.status; chrome(); if (status === "online") presence(true); } }
  else if (e.t === "full") { if (!full.has(e.project)) { full.add(e.project); toast("Plus de place sur le serveur de partage : des fichiers ne sont pas envoyés aux autres. Ils restent sur ce Mac."); } }
  else if (e.t === "presence") hear(e.p);
  else if (e.t === "notice") { unseen++; chrome(); toast(e.body, { label: "Voir", run: () => open(e.b, e.item) }); }
  else if (e.t === "file") document.querySelectorAll<HTMLImageElement>(`img[data-hash="${e.hash}"]`).forEach((i) => { i.closest(".picture")?.classList.remove("missing"); i.src = i.src + (i.src.includes("?") ? "&" : "?") + "r=1"; });
  else if (e.t === "progress") document.querySelectorAll<HTMLImageElement>(`img[data-hash="${e.hash}"]`).forEach((i) => { const b = i.closest<HTMLElement>(".picture"); if (b) b.dataset.pct = ` : ${e.pct} %`; });
  else if (e.t === "update") updateProgress(e.pct);
  else if (e.t === "backup") backupMoved(e.pct);
  // L'application va se fermer ou se relancer : elle attend cette réponse, deux secondes au plus.
  else if (e.t === "closing") settle().catch(() => {}).finally(settled);
  else if (e.t === "claude") { toast(`Claude ${CREA_EN ? e.what[0].toLowerCase() + e.what.slice(1) : e.what.replace(/^A /, "a ")} · ${e.title || "Sans titre"}`, { label: "Annuler", run: () => P.undoClaude(e.id) }); P.claudeMoved(); }
  else if (e.t === "browser") browserSeen();
  else if (e.t === "captured") captured(e);
  else if (e.t === "show" && document.body.classList.contains("ready")) showBoard(e.b);
  else if (e.t === "link" && document.body.classList.contains("ready")) invited();
});
/** Tableau que Claude vient de finir. */
const showBoard = async (id: string) => { await open(id); if (S.board.id === id) C.fit(); };
const invited = async () => { const l = await pendingLink(); if (l) await P.openJoin(l); };
(async () => {
  if (phone) { await tel.enter(); tel.fingers(); tel.keyboard(); }
  const i = await rpc("init", { lang: CREA_EN ? "en" : "fr" }); account = i.account ?? ""; S.me = i.me; S.home = i.home; S.settings = i.settings; S.labels = i.labels; look();
  unseen = (await rpc("notices")).filter((n: any) => !n.seen).length;
  const lastBoard = localStorage.getItem("last"); await open(lastBoard ?? S.home); if (!S.board) await open(S.home);
  status = stateOf(); chrome(); blankState();
  document.body.classList.add("ready"); if (native) document.body.classList.add("native");
  await invited();
  if (i.show) await showBoard(i.show);
  if (!phone && !document.querySelector(".veil")) newsOnce();
  if (!phone) backupReminder(P.openSettings);
  if (native) proposeUpdate();
})();
Object.assign(window as any, { crea: { S, C, build, reveal } });
