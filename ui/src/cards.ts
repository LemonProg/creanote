// Construit l'élément affiché pour chaque carte.
import { S, Item, item, kids, edit, set, plain, uid, orderAt, emit, readOnly } from "./state";
import { h, plural, clock, svg, menu } from "./dom";
import { icon, Icon } from "./icons";
import { renderText, toggleCheck } from "./editor";
import { copyText, fileUrl, openExternal, openFile, page } from "./api";
import { strokeEl } from "./draw";
import { buildTable } from "./table";
import { toggleTask } from "./repeat";

export const WIDTH: Record<string, number> = { note: 260, image: 300, column: 280, todo: 280, link: 280, doc: 120, board: 120, table: 420, swatch: 130, comment: 280, sketch: 300, file: 260, map: 320, ink: 100 };
export const COLORS = ["jaune", "peche", "rouge", "rose", "lilas", "bleu", "ciel", "menthe", "vert", "gris", "noir"];
export const COLOR_NAMES: Record<string, string> = { jaune: "Jaune", peche: "Pêche", rouge: "Rouge", rose: "Rose", lilas: "Lilas", bleu: "Bleu", ciel: "Ciel", menthe: "Menthe", vert: "Vert", gris: "Gris", noir: "Noir" };
export const TYPE_NAMES: Record<string, string> = { note: "Note", image: "Image", column: "Colonne", todo: "Liste de tâches", task: "Tâche", link: "Lien", doc: "Document", board: "Tableau", table: "Tableur", swatch: "Couleur", comment: "Commentaire", msg: "Commentaire", sketch: "Croquis", file: "Fichier", map: "Lieu", line: "Ligne", ink: "Dessin" };

const DAY = 86400000;
export function dueLabel(t: number) {
  const d = new Date(t), n = new Date(); n.setHours(0, 0, 0, 0);
  const days = Math.floor((new Date(t).setHours(0, 0, 0, 0) - +n) / DAY + 0.5);
  const day = days === 0 ? "Aujourd'hui" : days === 1 ? "Demain" : days === -1 ? "Hier" : d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}) });
  return d.getHours() || d.getMinutes() ? `${day}, ${clock(d)}` : day;
}
export const size = (n: number) => (n > 1e9 ? (n / 1e9).toFixed(1) + " Go" : n > 1e6 ? (n / 1e6).toFixed(1) + " Mo" : Math.max(1, Math.round(n / 1e3)) + " Ko").replace(".", ",");
export const member = (id: string) => S.board.members[id] ?? { name: "", color: "#888" };
export const avatar = (id: string, big = false) => face(member(id), big);
export function face(m: { name: string; color: string }, big = false) {
  const n = m.name || "?";
  return h("span.avatar" + (big ? ".big" : ""), { style: { "--c": m.color || "#888" }, title: m.name || "Sans nom" }, n.split(/\s+/).map((x) => x[0]).join("").slice(0, 2).toUpperCase());
}

/** Champ d'une ligne, enregistré à la sortie. */
export function field(value: string, ph: string, save: (v: string) => void, cls = "", next?: () => void) {
  const el = h<HTMLInputElement>("input.field.ctl" + (cls ? "." + cls : ""), { value, placeholder: ph, readonly: readOnly(), spellcheck: "true",
    onblur: () => { if (el.value !== value) save((value = el.value)); },
    onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter") { el.blur(); next?.(); } else if (e.key === "Escape") el.blur(); e.stopPropagation(); } });
  return el;
}

function body(id: string, v: Item, k: "text" | "cap", ph = "") {
  const el = renderText(v[k]?.d ?? []);
  el.dataset.edit = k;
  if (ph && !plain(v[k])) (el.firstElementChild as HTMLElement).dataset.ph = ph;
  el.addEventListener("click", (e) => {
    const t = e.target as HTMLElement, a = t.closest("a"), cm = t.closest<HTMLElement>("[data-cm]");
    if (a) { e.preventDefault(); openExternal(a.getAttribute("href")!); }
    else if (cm) emit("comment", cm.dataset.cm, cm);
    else if (t.dataset.k === "check" && !readOnly() && e.offsetX < 22 + (+t.dataset.in! || 0) * 20 && !el.classList.contains("ProseMirror")) {
      const i = [...el.children].indexOf(t);
      emit("settext", id, k, toggleCheck(v[k].d, i));
    }
  });
  return el;
}

export function imageBox(v: Item, w: number) {
  const rot = ((v.rot ?? 0) % 360 + 360) % 360, odd = rot % 180 !== 0;
  const nw = v.nw || v.w0 || 4, nh = v.nh || 3, rw = odd ? nh : nw, rh = odd ? nw : nh;
  const c = v.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  // Sans « crossorigin », WebKit interdit de relire l'image : ni export, ni pipette.
  const img = h<HTMLImageElement>("img", { crossorigin: "anonymous", src: fileUrl(v.file, pixels(w / c.w), v.mime === "image/svg+xml" ? v.mime : undefined), draggable: "false", alt: v.name ?? "", decoding: "async",
    onerror: () => { box.classList.add("missing"); } });
  img.dataset.hash = v.file;
  if (odd) Object.assign(img.style, { width: `${(rh / rw) * 100}%`, height: `${(rw / rh) * 100}%`, left: `${(1 - rh / rw) * 50}%`, top: `${(1 - rw / rh) * 50}%` });
  if (rot) img.style.transform = `rotate(${rot}deg)`;
  const full = h("div.full", { style: { width: `${100 / c.w}%`, height: `${100 / c.h}%`, left: `${(-c.x / c.w) * 100}%`, top: `${(-c.y / c.h) * 100}%` } }, img, strokes(v, 1000, (1000 * rh) / rw));
  const box = h("div.picture", { style: { "aspect-ratio": `${rw * c.w} / ${rh * c.h}` } }, full);
  return box;
}
/** Paliers de miniatures : on ne charge jamais plus grand que nécessaire à l'écran. */
export const pixels = (w: number) => [320, 640, 1200, 2400].find((p) => p >= w * Math.min(2, devicePixelRatio)) ?? 2400;

export function strokes(v: Item, w: number, hh: number) {
  const list = Object.entries(v).filter(([k]) => k.startsWith("s:"));
  if (!list.length) return null;
  return svg("svg", { class: "strokes", viewBox: `0 0 ${w} ${hh}`, preserveAspectRatio: "none" }, ...list.sort((a, b) => a[1].t - b[1].t).map(([k, s]) => strokeEl(s, k)));
}
export const inkColor = (c: string) => (c === "encre" ? "var(--ink)" : c);

export function boardTile(id: string, v: Item) {
  const info = S.board.infos[v.ref] ?? {};
  const n = info.boards ?? 0, c = info.cards ?? 0, u = info.unsorted ?? 0;
  const sub = [n ? plural(n, "% tableau", "% tableaux") : "", c || !(n || u) ? plural(c, "% carte", "% cartes") : "", u ? `${u} à trier` : ""].filter(Boolean).join(", ");
  return [
    h("div.tile", { "data-color": info.color ?? "bleu" }, icon((info.icon ?? "board") as Icon, 34), v.sc ? h("span.badge", { title: "Raccourci" }, icon("shortcut", 12)) : null, info.shared ? h("span.badge.right", { title: "Partagé" }, icon("users", 12)) : null),
    h("div.tname", { "data-rename": "board" }, info.away ? "Gardé sur ton Mac" : info.missing ? "Tableau supprimé" : info.title || "Sans titre"),
    h("div.tsub", null, info.away ? "" : info.tpl ? "Modèle" : sub),
  ];
}

const words = (t: any) => plain(t).split(/\s+/).filter(Boolean).length;

function content(id: string, v: Item): (Node | null)[] {
  const ro = readOnly();
  switch (v.type) {
    case "note": return [body(id, v, "text", "Écris quelque chose…"), v.sync ? h("button.synced.ctl", { onclick: (e: MouseEvent) => emit("copies", id, e.currentTarget) }, icon("sync", 12), "Synchronisée") : null];
    case "msg": return [h("div.who", null, avatar(v.by), h("b", null, member(v.by).name || "Sans nom"), h("time", null, dueLabel(v.at))), body(id, v, "text")];
    case "doc": return v.view === "card"
      ? [h("div.dhead", null, icon("doc", 15), h("b", null, v.title || "Sans titre")), h("div.dprev", null, renderText((v.text?.d ?? []).slice(0, 40)))]
      : [h("div.tile.paper", null, icon("doc", 30)), h("div.tname", { "data-rename": "title" }, v.title || "Sans titre"), h("div.tsub", null, `${words(v.text)} mots`)];
    case "board": return boardTile(id, v);
    case "column": {
      const l = kids(id);
      return [
        h("div.chead", null, field(v.title ?? "", "Nouvelle colonne", (t) => edit(set(id, { title: t }))), h("button.fold.ctl", { title: v.fold ? "Déplier" : "Replier", "aria-expanded": String(!v.fold), onclick: () => !ro && edit(set(id, { fold: v.fold ? null : true })) }, icon(v.fold ? "plus" : "minus", 14))),
        h("div.csub", null, plural(l.length, "% carte", "% cartes")),
        v.fold ? null : h("div.slot", { "data-slot": id }, l.map((i) => build(i))),
      ];
    }
    case "todo": {
      const l = kids(id), done = l.filter((i) => item(i)!.done).length;
      return [
        v.title != null ? field(v.title, "Titre de la liste", (t) => edit(set(id, { title: t })), "ttitle") : null,
        h("div.slot.tasks", { "data-slot": id }, l.map((i) => build(i))),
        h("div.listfoot", null, ro ? null : h("button.addtask.ctl", { onclick: () => { const n = uid(); edit([{ o: "new", id: n, v: { type: "task", in: id, o: orderAt(id, 1e9), text: "" } }]); emit("edit", n); } }, icon("plus", 14), "Ajouter une tâche"),
          done && l.length > 1 ? h("span.done-count", { title: `${done} sur ${l.length} terminée${done > 1 ? "s" : ""}` }, h("i", { style: { "--p": `${(done / l.length) * 100}%` } }), `${done}/${l.length}`) : null),
      ];
    }
    case "task": {
      const late = v.due && !v.done && v.due < Date.now() - (new Date(v.due).getHours() ? 0 : DAY);
      return [
        ro ? null : h("span.tgrip", { title: "Glisser pour déplacer cette tâche seule" }, icon("grip", 12)),
        h("button.box.ctl", { role: "checkbox", "aria-checked": String(!!v.done), "aria-label": "Terminée", onclick: () => !ro && toggleTask(id) }, v.done ? icon("check", 12) : null),
        h("div.tbody", null, body(id, v, "text", "Nouvelle tâche"), v.due || v.who ? h("div.chips", null, v.due ? h("span.chip" + (late ? ".late" : ""), null, icon(v.remind ? "bell" : "calendar", 11), dueLabel(v.due), v.rep ? icon("sync", 11) : null) : null, v.who ? h("span.chip", null, avatar(v.who), member(v.who).name || "Sans nom") : null) : null),
        v.done && !ro ? h("button.rm.ctl", { title: "Supprimer la tâche", onclick: () => edit(set(id, { del: Date.now(), delBy: S.me.id })) }, icon("trash", 13)) : null,
      ];
    }
    case "link": {
      if (!v.url) return [h("div.lform", null, icon("link", 16), field("", "Colle ou écris un lien, puis Entrée", (t) => emit("seturl", id, t)))];
      const yt = youtube(v.url);
      let host = v.url; try { host = new URL(v.url).hostname.replace(/^www\./, ""); } catch {}
      return [
        yt && v.play ? h("iframe.ctl.embed", { src: yt, allow: "fullscreen; encrypted-media; picture-in-picture", referrerpolicy: "strict-origin-when-cross-origin" }) : v.prev ? h("div.lprev", null, h("img", { crossorigin: "anonymous", "data-hash": v.prev, src: fileUrl(v.prev, 640), draggable: "false", alt: "" }), yt ? h("button.playbtn.ctl", { title: "Lire la vidéo", onclick: () => emit("local", id, { play: 1 }) }, icon("play", 22)) : null) : null,
        h("div.lbody", null, h("b", null, v.title || host), v.desc ? h("p", null, v.desc) : null,
          h("div.lfoot", null, h("a.ctl", { href: v.url, title: v.url, onclick: (e: Event) => { e.preventDefault(); openExternal(v.url); } }, icon("external", 12), host),
            !v.seen && !ro ? h("button.ctl.quiet", { onclick: () => emit("preview", id) }, "Charger l'aperçu") : null, yt && !v.prev && !v.play ? h("button.ctl.quiet", { onclick: () => emit("local", id, { play: 1 }) }, "Lire ici") : null)),
      ];
    }
    case "image": return [imageBox(v, v.w || WIDTH.image)];
    case "file": {
      const m = v.mime ?? "";
      // Sur une page web, un film ou un son ne se télécharge que si on le demande.
      const ask = page && !v.play && /^(video|audio)\//.test(m) ? h("button.mapoff.ctl", { onclick: () => emit("local", id, { play: 1 }) }, icon("play", 22), `${m[0] === "v" ? "Lire la vidéo" : "Écouter"} (${size(v.size ?? 0)})`) : null;
      if (ask && m[0] === "v") return [ask, h("div.fname", null, v.name)];
      if (m.startsWith("video/")) return [h("video.ctl", { src: fileUrl(v.file, undefined, m), controls: true, preload: "metadata", playsinline: "" }), h("div.fname", null, v.name)];
      const ext = (v.name ?? "").split(".").pop()!.slice(0, 5).toUpperCase();
      return [
        v.prev ? h("div.lprev", null, h("img", { crossorigin: "anonymous", "data-hash": v.prev, src: fileUrl(v.prev, 640), draggable: "false", alt: "" })) : null,
        h("div.frow", null, h("span.ext", null, m.startsWith("audio/") ? icon("audio", 18) : ext), h("div", null, h("b", null, v.name), h("small", null, size(v.size ?? 0))), h("button.ctl.quiet", { title: "Ouvrir", onclick: () => openFile(v.file, v.name) }, icon("external", 15))),
        ask ?? (m.startsWith("audio/") ? h("audio.ctl", { src: fileUrl(v.file, undefined, m), controls: true, preload: "metadata" }) : null),
      ];
    }
    case "swatch": {
      const fmt = v.fmt ?? "hex", t = fmt === "none" ? "" : colorText(v.hex, fmt);
      return [h("div.sw", { style: { background: v.hex, color: contrast(v.hex) } }, t ? h("span.ctl", { title: "Copier", onclick: () => { copyText(t); emit("toast", `${t} copié`); } }, t) : null), v.title != null ? field(v.title, "Nom de la couleur", (x) => edit(set(id, { title: x })), "swname") : null];
    }
    case "table": return [v.title != null ? field(v.title, "Titre du tableau", (t) => edit(set(id, { title: t })), "ttitle") : null, buildTable(id, v)];
    case "sketch": return [h("div.sheet", { style: { "aspect-ratio": `${v.sw ?? 1000} / ${v.sh ?? 700}` } }, strokes(v, v.sw ?? 1000, v.sh ?? 700) ?? h("span.hint", null, icon("draw", 18), "Double-clique pour dessiner"))];
    case "ink": return [strokes(v, v.sw, v.sh)];
    case "map": {
      if (v.lat == null) return [h("div.lform", null, icon("map", 16), field(v.place ?? "", "Adresse ou lieu, puis Entrée", (t) => emit("geocode", id, t)))];
      const d = 0.6 / 2 ** ((v.zoom ?? 14) - 9);
      return [v.play ? h("iframe.ctl.mapf", { src: `https://www.openstreetmap.org/export/embed.html?bbox=${v.lon - d}%2C${v.lat - d / 2}%2C${v.lon + d}%2C${v.lat + d / 2}&marker=${v.lat}%2C${v.lon}` }) : h("button.mapoff.ctl", { onclick: () => emit("local", id, { play: 1 }) }, icon("map", 22), "Charger la carte depuis OpenStreetMap"),
        h("div.fname", null, v.place)];
    }
    case "comment": return [h("div.slot.msgs", { "data-slot": id }, kids(id).map((i) => build(i))), ro ? null : composer(id)];
    default: return [h("p", null, "Carte d'une version plus récente de CreaNote.")];
  }
}

/** Zone de saisie d'un commentaire : rien n'est enregistré avant l'envoi. */
export function composer(id: string) {
  const el = h("div.composer.ctl", { onclick: () => emit("compose", id, el) }, "Écrire un commentaire…");
  return el;
}

export function youtube(u: string) {
  const m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/.exec(u);
  if (m) return "https://www.youtube-nocookie.com/embed/" + m[1];
  const w = /vimeo\.com\/(\d+)/.exec(u);
  return w ? "https://player.vimeo.com/video/" + w[1] : null;
}

export function build(id: string): HTMLElement {
  const v = item(id)!;
  const el = h("div.card", { "data-id": id, "data-type": v.type });
  if (v.color) el.dataset.color = v.color;
  if (v.strip) el.style.setProperty("--strip", `var(--dot-${v.strip})`), el.classList.add("strip");
  if (v.fold) el.classList.add("folded");
  if (v.done) el.classList.add("done");
  if (v.lock) el.classList.add("locked");
  if (v.sel) el.classList.add("sel");
  if (v.view === "card") el.classList.add("wide");
  if (v.type === "task" && v.ind) el.style.setProperty("--in", v.ind);
  el.append(...content(id, v).filter(Boolean) as Node[]);
  if (v.cap && v.type !== "note") { const c = body(id, v, "cap", "Ajouter une légende"); c.classList.add("cap"); el.append(c); }
  const labels = Object.entries(v).filter(([k]) => k.startsWith("l:"));
  if (labels.length) el.append(h("div.labels", null, labels.map(([k, l]) => h("span.label", { "data-label": k.slice(2), style: { "--c": `var(--dot-${l.c})` } }, l.n))));
  const re = new Map<string, string[]>();
  for (const k of Object.keys(v)) if (k.startsWith("e:")) { const [, e, u] = k.split(":"); re.set(e, [...(re.get(e) ?? []), u]); }
  if (re.size) el.append(h("div.reacts", null, [...re].map(([e, us]) => h("button.ctl" + (us.includes(S.me.id) ? ".on" : ""), { title: us.map((u) => member(u).name || "Sans nom").join(", "), onclick: () => react([id], e) }, e, us.length > 1 ? h("small", null, String(us.length)) : null))));
  const pins = kids("on:" + id);
  if (pins.length) {
    const n = pins.reduce((s, p) => s + kids(p).length, 0);
    el.append(h("button.pin.ctl", { title: "Commentaires", onclick: (e: MouseEvent) => emit("comment", pins[0], e.currentTarget) }, icon("comment", 13), String(n)));
  }
  return el;
}
export function react(ids: string[], e: string) {
  const all = ids.every((i) => item(i)?.[`e:${e}:${S.me.id}`]);
  edit(ids.flatMap((i) => set(i, { [`e:${e}:${S.me.id}`]: all ? null : true })));
}

// --- Couleurs -------------------------------------------------------------------
export const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const contrast = (hex: string) => { const [r, g, b] = rgb(hex); return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? "#20262e" : "#fff"; };
export function hsl(hex: string) {
  const [r, g, b] = rgb(hex).map((x) => x / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, Math.round(l * 100)];
  const s = d / (1 - Math.abs(2 * l - 1)), hh = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round(hh * 60), Math.round(s * 100), Math.round(l * 100)];
}
export function colorText(hex: string, fmt: string) {
  if (fmt === "rgb") return `rgb(${rgb(hex).join(", ")})`;
  if (fmt === "hsl") { const [a, b, c] = hsl(hex); return `hsl(${a}, ${b}%, ${c}%)`; }
  return hex.toUpperCase();
}
export { menu };
