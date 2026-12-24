// Fenêtre ouverte par l'icône : où envoyer, et quoi.
import { lire } from "./page.js";
import { t, traduire } from "./langue.js";
traduire(document);
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const garde = await chrome.storage.local.get(["b", "titre"]), { echec } = await chrome.storage.session.get("echec");
$("titre").textContent = garde.titre ?? t("Accueil");

const dire = (mot, non = false) => { $("mot").textContent = mot; $("mot").className = non ? "non" : ""; $("mot").hidden = false; };
if (echec) { dire(echec, true); chrome.storage.session.remove("echec"); }
const fond = async (m) => { const r = await chrome.runtime.sendMessage(m); if (r?.err) throw new Error(r.err); return r; };

let occupe = false;
async function envoyer(bouton, quoi) {
  if (occupe) return; occupe = true; bouton.disabled = true; dire(t("Envoi…"));
  const lent = setTimeout(() => dire(t("Ouverture de CreaNote…")), 1500);
  try { const r = await fond({ do: "send", tab: { id: tab.id, windowId: tab.windowId, title: tab.title }, quoi }), titre = r.title || t("Sans titre"); $("titre").textContent = titre; dire(t("Envoyé dans « % », à trier.", titre)); bouton.classList.add("fait"); } catch (e) { dire(e.message, true); }
  clearTimeout(lent); occupe = false; bouton.disabled = false;
}
$("page").onclick = (e) => envoyer(e.currentTarget, { kind: "page" });
$("shot").onclick = (e) => envoyer(e.currentTarget, { kind: "shot" });
$("text").onclick = (e) => envoyer(e.currentTarget, { kind: "text" });

// --- Choix du tableau -----------------------------------------------------------------------
let tour = 0, attente;
async function chercher() {
  const n = ++tour; if (!$("liste").childElementCount) $("liste").replaceChildren(el("p", { textContent: t("Chargement…") }));
  try {
    const { boards } = await fond({ do: "boards", q: $("q").value.trim() }); if (n !== tour) return;
    const { b } = await chrome.storage.local.get("b");
    $("liste").replaceChildren(...boards.map((x) => {
      const titre = x.title || t("Sans titre"), sous = [x.in && t("dans %", x.in), x.shared && t("partagé : les autres le verront")].filter(Boolean).join(", ");
      return el("button", { className: x.id === b || (!b && x.home) ? "on" : "", onclick: async () => { await chrome.storage.local.set({ b: x.home ? "" : x.id, titre }); $("titre").textContent = titre; ouvrir(false); } }, el("b", { textContent: titre }), ...(sous ? [el("small", { textContent: sous })] : []));
    }), ...(boards.length ? [] : [el("p", { textContent: t("Aucun tableau à ce nom.") })]));
  } catch (e) { if (n === tour) $("liste").replaceChildren(el("p", { textContent: e.message })); }
}
function ouvrir(oui) { $("choix").hidden = !oui; $("ou").setAttribute("aria-expanded", String(oui)); if (oui) { $("q").value = ""; $("q").focus(); chercher(); } }
$("ou").onclick = () => ouvrir($("choix").hidden);
$("q").oninput = () => { clearTimeout(attente); attente = setTimeout(chercher, 120); };

// --- Contenu de la page --------------------------------------------------------------------------
try {
  const p = (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: lire }))[0].result;
  if (p.selection) { $("text").hidden = false; $("extrait").textContent = p.selection.slice(0, 90); }
  if (p.images.length) {
    $("images").hidden = false;
    $("grille").replaceChildren(...p.images.map((i) => { const b = el("button", { title: i.alt || t("Envoyer cette image"), onclick: () => envoyer(b, { kind: "image", src: i.src }) }, el("img", { src: i.src, alt: i.alt, referrerPolicy: "no-referrer" })); b.querySelector("img").onerror = () => b.remove(); return b; }));
  }
} catch { $("page").disabled = $("shot").disabled = true; if (!echec) dire(t("Le navigateur protège cette page : elle ne peut pas être envoyée."), true); }
