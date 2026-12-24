// Prend ce que la personne a choisi et le remet à l'application CreaNote de ce Mac. Rien ne part sur internet.
import { lire, prendre, cadrer, dire } from "./page.js";
import { t } from "./langue.js";
const HOTE = "app.creanote.navigateur";

export async function demander(q) {
  let r;
  try { r = await chrome.runtime.sendNativeMessage(HOTE, q); } catch (e) {
    throw new Error(/not found|forbidden/i.test(e.message) ? t("CreaNote n'est pas relié. Ouvre CreaNote, puis Réglages, Navigateur.") : t("CreaNote ne répond pas. Ouvre l'application, puis recommence."));
  }
  if (r?.err) throw new Error(r.err);
  return r;
}
const dans = async (tab, func, args = [], frame = 0) => (await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [frame] }, func, args }))[0]?.result;

// --- Images ---------------------------------------------------------------------------
const base64 = async (b) => { const o = new Uint8Array(await b.arrayBuffer()); let t = ""; for (let i = 0; i < o.length; i += 32768) t += String.fromCharCode(...o.subarray(i, i + 32768)); return btoa(t); };
/** Garde les formats que CreaNote sait lire, convertit les autres (AVIF…). */
async function lisible(dataUrl) {
  if (!dataUrl) return null;
  if (/^data:image\/(png|jpeg|gif|webp);base64,/.test(dataUrl)) return dataUrl.slice(dataUrl.indexOf(",") + 1);
  try { return await dessiner(await (await fetch(dataUrl)).blob()); } catch { return null; }
}
/** Redessine une image, en entier ou en partie. */
async function dessiner(blob, part, max = Infinity) {
  const i = await createImageBitmap(blob), k = part ? i.width / part.de : 1;
  const [x, y, w, h] = part ? [part.x * k, part.y * k, part.w * k, part.h * k] : [0, 0, i.width, i.height], z = Math.min(1, max / w);
  const c = new OffscreenCanvas(Math.round(w * z), Math.round(h * z));
  c.getContext("2d").drawImage(i, x, y, w, h, 0, 0, c.width, c.height); i.close();
  return base64(await c.convertToBlob({ type: "image/webp", quality: 0.92 }));
}
const photo = (tab) => chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
/** Le navigateur limite les captures à deux par seconde : on retente une fois. */
const ecran = async (tab, part, max) => dessiner(await (await fetch(await photo(tab).catch(async () => { await new Promise((ok) => setTimeout(ok, 1100)); return photo(tab); }))).blob(), part, max);
const nom = (src) => { try { return decodeURIComponent(new URL(src).pathname.split("/").pop()).slice(0, 80); } catch { return ""; } };

async function image(tab, src, b, frame = 0) {
  const envoi = { do: "add", kind: "image", b, name: /^http/.test(src) ? nom(src) : "" };
  const data = await lisible(await dans(tab, prendre, [src], frame).catch(() => null));
  if (data) return demander({ ...envoi, data });
  let refus = new Error(t("Cette image ne se laisse pas copier."));
  // Le site ne la donne pas à sa propre page : l'application la demande elle-même, sinon on la découpe à l'écran.
  if (/^https?:/.test(src)) try { return await demander({ ...envoi, src }); } catch (e) { refus = e; }
  const r = frame ? null : await dans(tab, cadrer, [src]).catch(() => null);
  if (!r) throw refus;
  return demander({ ...envoi, data: await ecran(tab, r) });
}

// --- Envoi ------------------------------------------------------------------------------
async function envoyer(tab, quoi, frame) {
  const { b = "" } = await chrome.storage.local.get("b");
  let r;
  if (quoi.kind === "image") r = await image(tab, quoi.src, b, frame);
  else if (quoi.kind === "shot") r = await demander({ do: "add", kind: "image", b, name: tab.title ?? "", data: await ecran(tab) });
  else {
    const p = await dans(tab, lire).catch(() => { throw new Error(t("Le navigateur protège cette page : elle ne peut pas être envoyée.")); });
    if (quoi.kind === "text") r = await demander({ do: "add", kind: "text", b, text: quoi.text || p.selection, url: p.url, title: p.title });
    else {
      const data = p.image ? await lisible(await dans(tab, prendre, [p.image]).catch(() => null)) : await ecran(tab, null, 1200).catch(() => null);
      r = await demander({ do: "add", kind: "page", b, url: p.url, title: p.title, desc: p.desc, ...(data ? { data } : p.image ? { src: p.image } : {}) });
    }
  }
  await chrome.storage.local.set({ titre: r.title || t("Sans titre") });
  return r;
}

chrome.runtime.onMessage.addListener((m, de, rendre) => {
  // Seule la fenêtre de l'extension parle ici.
  if (de.id !== chrome.runtime.id || de.url !== chrome.runtime.getURL("fenetre.html")) return;
  if (m.do === "boards") demander(m).then(rendre, (e) => rendre({ err: e.message }));
  else if (m.do === "send") envoyer(m.tab, m.quoi).then(rendre, (e) => rendre({ err: e.message })).finally(aJour);
  else return;
  return true;
});

// --- Clic droit ----------------------------------------------------------------------------
async function menus() {
  const { titre = t("Accueil") } = await chrome.storage.local.get("titre"), nomme = titre.replace(/[%&]/g, "$&$&").slice(0, 40);
  await chrome.contextMenus.removeAll();
  for (const [id, quoi] of [["image", "cette image"], ["selection", "ce texte"], ["page", "cette page"]]) chrome.contextMenus.create({ id, contexts: [id], title: t(`Envoyer ${quoi} dans CreaNote, « % »`, nomme) }, () => void chrome.runtime.lastError);
}
chrome.storage.onChanged.addListener((c) => { if (c.titre) menus(); });
chrome.contextMenus.onClicked.addListener(async (i, tab) => {
  const quoi = i.menuItemId === "image" ? { kind: "image", src: i.srcUrl } : i.menuItemId === "selection" ? { kind: "text", text: i.selectionText } : { kind: "page" };
  try {
    if (quoi.kind === "text") quoi.text = (await dans(tab, () => String(getSelection()), [], i.frameId).catch(() => "")) || quoi.text;
    await envoyer(tab, quoi, i.frameId);
    await dans(tab, dire, [t("Envoyé dans CreaNote")]).catch(() => {});
  } catch (e) {
    // Le détail nomme peut-être un tableau : il s'affiche dans la fenêtre de l'extension, pas dans la page.
    await chrome.storage.session.set({ echec: e.message });
    await chrome.action.openPopup().catch(() => dans(tab, dire, [t("Non envoyé. Clique sur l'icône CreaNote pour savoir pourquoi.")]).catch(() => {}));
  }
  aJour();
});

// --- Mise à jour ------------------------------------------------------------------------------
/** L'application a rangé une version plus récente de l'extension dans son dossier : on la charge, une seule fois. */
async function aJour() {
  const r = await demander({ do: "hello" }).catch(() => null), { essai } = await chrome.storage.local.get("essai");
  if (!r?.version || r.version === chrome.runtime.getManifest().version || essai === r.version) return;
  await chrome.storage.local.set({ essai: r.version }); chrome.runtime.reload();
}
chrome.runtime.onInstalled.addListener(() => { menus(); aJour(); });
chrome.runtime.onStartup.addListener(() => { menus(); aJour(); });
