// Versions d'un tableau, archives, et fenêtre des nouveautés.
import { S, emit, item, kids, saveSettings, send } from "./state";
import { h, plural, clock, modal, toast } from "./dom";
import { icon, Icon } from "./icons";
import { openArchive, reveal } from "./api";

const fail = (e: any) => toast(e?.message ?? String(e));
export const when = (t: number) => { const d = new Date(t), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5); return `${days === 0 ? "Aujourd'hui" : days === 1 ? "Hier" : d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })} à ${clock(d)}`; };

export async function openVersions() {
  const b = S.board.id, title = S.board.meta.title || "Sans titre", name = h<HTMLInputElement>("input.field.big", { placeholder: "Nom, par exemple « Validée par le client »", maxlength: "80" }), list = h("div.people.versions");
  const m = modal("versions-all", [h("h3", null, `Versions de « ${title} »`), h("div.form", null,
    h("p", null, "CreaNote garde l'état du tableau pendant que tu travailles, au plus une fois par demi-heure. Ouvrir une version en fait une copie sur l'accueil : le tableau d'aujourd'hui ne change pas."),
    h("form.row", { onsubmit: async (e: Event) => { e.preventDefault(); try { await send("version_save", { b, name: name.value.trim() || "Version gardée" }); name.value = ""; await show(); } catch (x) { fail(x); } } }, name, h("button.primary", null, "Garder")), list,
    h("p.note", null, "Une par jour au bout de 24 heures, effacées après 30 jours. Celles que tu nommes restent. Tout est sur ce Mac, y compris pour un projet partagé."),
    h("div.row.end", null, h("button.quiet.danger", { onclick: () => wipe() }, "Effacer toutes les versions")))]);
  const open = async (v: any) => { try { const r = await send("version_open", { id: v.id, title: `${title} (${v.name || when(v.at).toLowerCase()})` }); m.close(); emit("open", r.id); toast("Copie posée sur l'accueil. L'original n'a pas changé."); } catch (e) { fail(e); } };
  const show = async () => {
    const l = await send("versions", { b });
    list.replaceChildren(...l.map((v: any) => h("div.row", null, h("span", null, h("b", null, v.name || when(v.at)), h("small", null, (v.name ? when(v.at) + ", " : "") + plural(v.cards, "% carte", "% cartes"))), h("button.quiet", { onclick: () => open(v) }, "Ouvrir une copie"), h("button.quiet", { title: "Effacer cette version", onclick: async () => { await send("version_forget", { b, id: v.id }).catch(fail); show(); } }, icon("trash", 15)))), ...(l.length ? [] : [h("p.note", null, "Aucune version pour l'instant.")]));
  };
  const wipe = () => { const c = modal("confirm", [h("h3", null, "Effacer toutes les versions de ce tableau ?"), h("p", null, "Le tableau lui-même ne change pas. Ses anciens états seront perdus."), h("div.row.end", null, h("button.quiet", { onclick: () => c.close() }, "Annuler"), h("button.primary.danger", { onclick: async () => { c.close(); await send("version_forget", { b }).catch(fail); show(); } }, "Effacer"))]); };
  show().catch(fail);
}

// --- Archives ---------------------------------------------------------------------------
export async function saveArchive(b = S.board.id) {
  const all = b === S.home; toast("Préparation de l'archive…");
  try {
    const r = await send("archive", { b, ...(all ? { name: `CreaNote ${new Date().toLocaleDateString("fr-FR").replace(/\//g, "-")}` } : {}) });
    toast(`« ${r.name} » enregistrée dans Téléchargements.${r.missing ? ` Il y manque ${r.missing} fichier${r.missing > 1 ? "s" : ""} pas encore arrivé${r.missing > 1 ? "s" : ""} sur ce Mac.` : ""}`, { label: "Afficher", run: () => reveal(r.path) });
  } catch (e) { fail(e); }
}
export async function readArchive(f: Blob) {
  toast("Ouverture de l'archive…");
  try { const r = await openArchive(f); emit("open", r.id); toast(`« ${r.title || "Sans titre"} » est sur ton accueil.`); } catch (e) { fail(e); }
}
export const chooseArchive = () => { const i = h<HTMLInputElement>("input", { type: "file", accept: ".creanote", onchange: () => i.files?.[0] && readArchive(i.files[0]) }); i.click(); };

// --- Nouveautés --------------------------------------------------------------------------
const NEWS = "0.3.0";
const LIST: [Icon, string, string][] = [
  ["wand", "Claude pose tes vraies images", "Donne-lui des adresses web ou des fichiers de ton Mac : il les range dans un storyboard sans les redessiner. Il ajoute aussi liens, fichiers, tâches datées et commentaires, et range tes cartes. Quitte puis rouvre Claude après la mise à jour."],
  ["users", "Partager sans rien régler", "Ni compte, ni clé, ni adresse : ouvre un tableau, puis Partager. Tu peux aussi passer par ton propre serveur : Réglages, puis Serveur de partage."],
  ["globe", "En français et en anglais", "CreaNote suit la langue de ton Mac. Pour en choisir une autre : Réglages, puis Langue."],
  ["archive", "Une sauvegarde automatique", "Branche un disque, choisis un dossier dans Réglages : CreaNote y copie tous tes tableaux, chiffrés, et s'en occupe ensuite tout seul."],
  ["globe", "Capturer depuis le navigateur", "Envoie une image, une page ou un texte dans un tableau, en un clic. Réglages, puis Capturer depuis le navigateur."],
  ["globe", "Un lien à montrer à un client", "Partager, puis Créer le lien : ton tableau s'ouvre en lecture seule dans son navigateur, sans rien installer. Tu peux couper le lien à tout moment."],
  ["phone", "Tes tableaux sur ton téléphone", "Lis et modifie tout depuis ton téléphone, même sans réseau. Tout part chiffré, et rien ne part avant que tu l'actives : Réglages, puis Mes appareils."],
  ["draw", "Des formes pour dessiner", "Ligne, flèche, rectangle, ellipse, triangle et étoile, vides ou pleins. Garde ⇧ enfoncée pour un carré, un cercle ou une ligne bien droite."],
  ["eraser", "Effacer dans les dessins de Claude", "Double-clique sur le dessin, puis Dessiner. La gomme estompe l'élément visé : clique pour l'effacer."],
  ["pointer", "Tout se déplace, d'où qu'on le prenne", "Glisse une carte par n'importe quel endroit, même son texte. Double-clique pour modifier. Une liste de tâches bouge en entier ; pour une seule tâche, prends la petite poignée à sa gauche."],
  ["todo", "Mes tâches", "Les tâches de tous tes tableaux, par échéance. Bouton en haut à droite, ou touche T. Une tâche peut aussi se répéter : clique dessus, puis Échéance."],
  ["search", "Tout au clavier", "⌘K ouvre la recherche, qui propose maintenant tes favoris et des actions : essaie « sombre » ou « exporter »."],
  ["star", "Favoris", "L'étoile à côté du titre d'un tableau le garde en tête de la recherche."],
  ["undo", "Versions", "Retrouve un tableau comme il était hier ou la semaine dernière. Réglages, puis Versions de ce tableau."],
  ["archive", "Archives", "Un projet entier dans un seul fichier, à garder ailleurs ou à rouvrir sur un autre Mac. Menu Exporter, ou Réglages pour tout sauvegarder."],
  ["layers", "Groupes", "⌘G lie les cartes sélectionnées : elles bougent ensemble. ⌘⇧G les sépare."],
  ["swatch", "Palette d'une image", "Sélectionne une image, puis Palette : ses couleurs deviennent des cartes."],
  ["file", "Aperçu des documents", "La première page des PDF et des fichiers Word, Excel ou PowerPoint s'affiche sur la carte."],
  ["map", "Mini-carte", "Sur un grand tableau, un plan en bas à gauche montre où tu es. Clique dedans pour t'y rendre."],
];
export function openNews() {
  const mac = /Mac/.test(navigator.platform), m = modal("news-all", [h("h3", null, "Nouveautés de CreaNote"), h("div.newslist", null, LIST.map(([i, t, d]) => h("div", null, h("span.mini", { "data-color": "bleu" }, icon(i, 16)), h("span", null, h("b", null, t), h("small", null, mac ? d : d.replace(/⌘⇧/g, "Ctrl+Maj+").replace(/⌘/g, "Ctrl+")))))), h("div.row.end", null, h("button.primary", { onclick: () => m.close() }, "C'est parti"))]);
}
/** Une fois après la mise à jour. Une première installation n'a rien de « nouveau ». */
export function newsOnce() {
  if (S.settings.news === NEWS) return;
  const known = S.board.id !== S.home || kids("").some((i) => item(i)?.type === "board");
  saveSettings({ news: NEWS }); if (known) openNews();
}
