// La page web d'un tableau montré par lien : on regarde, on ouvre, rien ne se modifie.
import { S, item, kids, load, on, emit, remoteChange } from "../state";
import { rpc, listen, boot, openExternal } from "../api";
import { h, Kid, toast, track, closePop } from "../dom";
import { icon } from "../icons";
import * as C from "../canvas";
import * as P from "../panels";
import { fingers } from "../tel/doigts";

const code = location.hash.slice(1), app = document.getElementById("app")!;
const top_ = h("header.top"), zoom = h("div.zoom"), empty = h("div.blank", { hidden: true }), veil = h("div.welcome");
app.append(top_, h("div.main", null, C.stage)); C.stage.append(zoom, empty); C.stage.classList.add("grab");
document.body.classList.add("page");
const small = matchMedia("(max-width: 700px), (max-height: 480px) and (pointer: coarse)"), size = () => document.body.classList.toggle("phone", small.matches);
size(); small.addEventListener("change", size);
const dark = matchMedia("(prefers-color-scheme: dark)");
const look = () => { document.documentElement.dataset.theme = dark.matches ? "dark" : "light"; document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--chrome").trim()); };
look(); dark.addEventListener("change", look);

/** Écran entier, tant qu'il n'y a rien à montrer. */
const say = (...k: Kid[]) => { veil.replaceChildren(h("div.wcard", null, ...k)); if (!veil.isConnected) document.body.append(veil); };
const again = () => h("button.primary", { onclick: () => location.reload() }, "Réessayer");
const coming = (t = "La page arrive…") => say(h("div.spin"), h("p", null, t));
const ended = () => { document.title = "CreaNote"; app.remove(); closePop(); document.querySelectorAll(".veil").forEach((v) => v.remove()); say(h("h1", null, "Cette page n'est plus partagée"), h("p", null, "Demande un nouveau lien à la personne qui te l'a envoyé.")); };

// --- Application -------------------------------------------------------------------------
// CreaNote n'existe que sur Mac. Un iPad se présente comme un Mac, mais il a un écran tactile.
const mac = /Mac/.test(navigator.platform) && navigator.maxTouchPoints < 2;
const deep = "creanote://rejoindre/" + code;
/** Appelle l'application sans clic. Safari affiche une erreur si l'adresse principale change et que l'application manque ; un cadre caché se tait. */
const call = () => {
  if ("chrome" in window) return void (location.href = deep);
  const f = h("iframe", { src: deep, style: "display:none" }); document.body.append(f); setTimeout(() => f.remove(), 60000);
};
function openApp() {
  let gone = false; const left = () => { gone = true; };
  addEventListener("blur", left, { once: true }); location.href = deep;
  setTimeout(() => { removeEventListener("blur", left); if (!gone && !document.hidden) toast("CreaNote ne s'est pas ouvert. Il n'est peut-être pas installé sur ce Mac.", { label: "Installer", run: () => window.open("/", "_blank", "noopener") }); }, 2500);
}

/** Prévient la personne qui tient ce serveur. Le lien est joint : sans lui, elle ne peut rien voir. */
async function report() {
  const to = (await fetch("/contact.txt").then((r) => (r.ok ? r.text() : "")).catch(() => "")).trim();
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(to)) return toast("Ce serveur n'a pas indiqué d'adresse de contact.");
  const body = `Pourquoi je signale cette page :\n\n\n\nMon nom et mon adresse e-mail :\n\n\nPage : ${location.origin}/v/?web#${code}`;
  location.href = `mailto:${to}?subject=${encodeURIComponent("Signaler une page CreaNote")}&body=${encodeURIComponent(body)}`;
}

// --- Navigation ----------------------------------------------------------------------------
let online = "", opening = 0;
async function open(id: string, how: "push" | "back" = "push") {
  const turn = ++opening; if (S.board?.id === id) return;
  document.querySelectorAll(".veil").forEach((v) => v.remove());
  try { if (!(await load(id)) || turn !== opening) return; } catch (e) { return P.fail(e); }
  if (how === "push") history.pushState({ id }, "");
  C.reset(); if (!localStorage.getItem("seen:" + id)) { localStorage.setItem("seen:" + id, "1"); frame(); }
  show();
}
/** Tout le tableau, sauf si le texte devenait illisible : alors son début, à défiler. */
function frame() {
  const least = small.matches ? 0.5 : 0.3; C.fit(undefined, false); if (S.view.z >= least) return;
  const b = C.bounds(kids(""))!; S.view = { z: least, x: 20 - b.x * least, y: 20 - b.y * least }; C.applyView();
}
addEventListener("popstate", (e) => open(e.state?.id ?? S.home, "back"));
addEventListener("hashchange", () => location.reload());
on("open", (id: string) => open(id)); on("toast", toast);

function show() {
  const p = S.board.path, up = p[p.length - 2];
  document.title = S.board.meta.title || "Sans titre";
  const crumbs = small.matches ? [] : p.slice(0, -1).flatMap((b) => [h("button.crumb", { onclick: () => open(b.id) }, b.title || "Sans titre"), h("i", null, "/")]);
  top_.replaceChildren(
    h("div.left", null, up ? h("button.ib", { title: "Tableau précédent", "aria-label": "Tableau précédent", onclick: () => open(up.id) }, icon("back")) : null, h("div.crumbs", null, ...crumbs, h("h1.crumb.now", null, S.board.meta.title || "Sans titre")), h("span.pill", null, "Lecture seule"), online === "offline" ? h("span.pill", null, "Hors ligne") : null),
    h("div.right", null, h("button.txt.report", { onclick: report }, "Signaler"), mac ? h("button.txt", { onclick: openApp }, icon("external", 16), "Ouvrir dans CreaNote") : null));
  empty.hidden = kids("").length > 0; empty.replaceChildren("Cette page est vide pour l'instant.");
}
on("meta", show); on("items", () => { empty.hidden = kids("").length > 0; });
on("view", () => zoom.replaceChildren(h("button", { title: "Dézoomer", "aria-label": "Dézoomer", onclick: () => C.zoomAt(S.view.z / 1.25, undefined, undefined, true) }, icon("minus", 15)), h("button.pct", { title: "Voir toute la page", onclick: () => C.fit() }, `${Math.round(S.view.z * 100)} %`), h("button", { title: "Zoomer", "aria-label": "Zoomer", onclick: () => C.zoomAt(S.view.z * 1.25, undefined, undefined, true) }, icon("plus", 15))));

// --- Gestes ----------------------------------------------------------------------------------
/** Un clic ou un appui suffit : il n'y a rien à choisir, seulement à ouvrir. */
function tapped(t: HTMLElement) {
  if (t.closest(".ctl:not(td):not(.field)")) return;
  const id = t.closest<HTMLElement>(".card")?.dataset.id, v = id && item(id); if (!v || t.closest("a")) return;
  if (v.type === "board") open(v.ref);
  else if (v.type === "doc") P.openDoc(id);
  else if (v.type === "image" && !t.closest(".cap")) P.openImage(id);
  else if (v.type === "link" && v.url && !t.closest(".cap")) openExternal(v.url);
}
fingers(tapped);
C.stage.addEventListener("pointerdown", (e) => {
  const t = e.target as HTMLElement; if (e.pointerType === "touch" || t.closest(".zoom, iframe, video, audio")) return;
  e.stopImmediatePropagation(); if (e.button > 1) return; if (e.button) e.preventDefault();
  const v = { ...S.view }; let moved = false;
  track(e, (m) => {
    const dx = m.clientX - e.clientX, dy = m.clientY - e.clientY; if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true; C.stage.classList.add("grabbing"); S.view.x = v.x + dx; S.view.y = v.y + dy; C.applyView();
  }, (_, cancelled) => {
    C.stage.classList.remove("grabbing"); if (!moved) { if (!cancelled && !e.button) tapped(t); return; }
    // Un glisser ne doit pas finir en clic sur le lien ou le bouton visé au départ.
    const mute = (c: Event) => { c.stopPropagation(); c.preventDefault(); }; addEventListener("click", mute, true); setTimeout(() => removeEventListener("click", mute, true));
  });
}, true);
C.stage.addEventListener("dblclick", (e) => e.stopImmediatePropagation(), true);

// --- Arrivée ------------------------------------------------------------------------------------
let ready = false;
/** Montre la page dès qu'elle est là. Juste après la création du lien, elle peut encore être en route. */
async function start() {
  const m = await rpc("info", { id: S.home });
  if (m.off) return coming("Cette page n'est pas disponible pour le moment."); if (!m.page || ready) return;
  ready = true; await load(S.home); history.replaceState({ id: S.home }, "");
  document.body.classList.add("ready"); C.reset(); localStorage.setItem("seen:" + S.home, "1"); frame(); show(); veil.remove();
  // L'application s'ouvre d'elle-même si elle est là. Sinon rien ne se passe, et la page est déjà affichée.
  if (mac && !location.search.includes("web") && !sessionStorage.getItem("app")) { sessionStorage.setItem("app", "1"); setTimeout(call, 400); }
}
function heard(e: any) {
  if (e.t === "change") { remoteChange(e); if (!ready || !online) return void start(); if (e.meta?.off) e.b === S.home ? location.reload() : e.b === S.board.id && open(S.home); }
  else if (e.t === "boards" && S.board) {
    const hit = [...S.board.items].filter(([, v]) => v.ref && e.infos[v.ref] && JSON.stringify(e.infos[v.ref]) !== JSON.stringify(S.board.infos[v.ref])).map(([i]) => i);
    for (const [k, v] of Object.entries<any>(e.infos)) { S.board.infos[k] = v; const p = S.board.path.find((x) => x.id === k); if (p && v.title !== undefined && p.title !== v.title) { p.title = v.title; show(); } }
    if (hit.length) emit("items", hit, true);
  }
  else if (e.t === "sync") {
    if (e.status === "removed" || e.status === "refused") return ended();
    if (e.status === "connecting") return;
    online = e.status; if (ready) show(); else if (online === "online") { coming(); start(); } else coming("Pas de connexion. La page s'ouvrira dès qu'elle revient.");
  }
}
(async () => {
  coming();
  if (!/^[\w-]{80,}$/.test(code)) return say(h("h1", null, "Ce lien est incomplet"), h("p", null, "Copie-le en entier depuis le message que tu as reçu, puis ouvre-le à nouveau."));
  try { await boot(code); } catch (e: any) { return say(h("h1", null, "La page ne peut pas s'ouvrir"), h("p", null, e?.message ?? String(e)), again()); }
  const i = await rpc("init"); S.me = i.me; S.home = i.home;
  listen(heard);
  const wake = () => { if (!document.hidden) rpc("wake").catch(() => {}); };
  document.addEventListener("visibilitychange", wake); addEventListener("online", wake); addEventListener("pageshow", wake);
})();
Object.assign(window as any, { crea: { S, C } });
