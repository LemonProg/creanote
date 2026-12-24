// Le français est dans le code ; l'anglais, ici. Le navigateur de la personne décide.
const ANGLAIS = {
  "Accueil": "Home", "Sans titre": "Untitled", "Envoi…": "Sending…", "Ouverture de CreaNote…": "Opening CreaNote…", "Chargement…": "Loading…",
  "Envoyé dans « % », à trier.": "Sent to “%”, in Unsorted.", "dans %": "in %", "partagé : les autres le verront": "shared: the others will see it", "Aucun tableau à ce nom.": "No board with that name.",
  "Envoyer cette image": "Send this image", "Le navigateur protège cette page : elle ne peut pas être envoyée.": "The browser protects this page: it cannot be sent.",
  "CreaNote n'est pas relié. Ouvre CreaNote, puis Réglages, Navigateur.": "CreaNote is not connected. Open CreaNote, then Settings, Browser.",
  "CreaNote ne répond pas. Ouvre l'application, puis recommence.": "CreaNote is not answering. Open the app, then try again.",
  "Cette image ne se laisse pas copier.": "This image cannot be copied.",
  "Envoyer cette image dans CreaNote, « % »": "Send this image to CreaNote, “%”", "Envoyer ce texte dans CreaNote, « % »": "Send this text to CreaNote, “%”", "Envoyer cette page dans CreaNote, « % »": "Send this page to CreaNote, “%”",
  "Envoyé dans CreaNote": "Sent to CreaNote", "Non envoyé. Clique sur l'icône CreaNote pour savoir pourquoi.": "Not sent. Click the CreaNote icon to find out why.",
  "Envoyer dans": "Send to", "Chercher un tableau": "Find a board", "La page": "The page", "Lien, titre et image": "Link, title and image", "Capture d'écran": "Screenshot", "Ce qui est visible": "What is visible",
  "Le texte sélectionné": "The selected text", "Images de la page": "Images on the page",
};
const fr = /^fr/i.test(chrome.i18n.getUILanguage());
/** `mot` remplace le « % ». */
export const t = (texte, mot = "") => (fr ? texte : (ANGLAIS[texte] ?? texte)).replace("%", () => mot);
/** Textes écrits dans la fenêtre elle-même. */
export function traduire(doc) {
  if (fr) return;
  doc.documentElement.lang = "en";
  for (const e of doc.querySelectorAll("small,b,h2")) if (e.firstChild?.nodeType === 3) e.firstChild.data = t(e.firstChild.data);
  for (const e of doc.querySelectorAll("[placeholder]")) { e.placeholder = t(e.placeholder); e.ariaLabel = t(e.ariaLabel); }
}
