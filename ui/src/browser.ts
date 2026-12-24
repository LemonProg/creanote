// Relier le navigateur : l'extension qui envoie images, pages et textes dans « À trier ».
import { rpc, browser, copyText } from "./api";
import { emit } from "./state";
import { node } from "./canvas";
import { h, modal, toast } from "./dom";
import { icon } from "./icons";

const fail = (e: any) => toast(e?.message ?? String(e));
const PAGE = "chrome://extensions";
let shown: (() => void) | null = null;
/** L'extension vient de parler à l'application. */
export const browserSeen = () => shown?.();
export const captured = (e: any) => toast(`Reçu du navigateur dans « ${e.title || "Sans titre"} »`, { label: "Voir", run: () => { emit("open", e.b, e.item); setTimeout(() => node(e.item)?.scrollIntoView({ block: "center" }), 600); } });

export async function openBrowser() {
  const body = h("div.form"); modal("browser", [h("h3", null, "Capturer depuis le navigateur"), body], () => { shown = null; });
  const what = h("p.note", null, "L'extension parle directement à CreaNote sur ce Mac, sans serveur. Elle ne regarde une page que lorsque tu cliques, et n'a accès qu'aux titres de tes tableaux. Les sites, eux, n'ont accès à rien.");
  const link = async () => { try { steps(await browser.link()); } catch (e) { fail(e); } };
  const cut = h("button.quiet.danger", { onclick: async () => { try { await browser.unlink(); show(); } catch (e) { fail(e); } } }, "Couper la capture");
  const steps = (l: { id: string; name: string }[]) => {
    if (!body.isConnected) return;
    if (!l.length) return void body.replaceChildren(h("p", null, "Aucun navigateur compatible trouvé. La capture marche avec Dia, Google Chrome, Arc, Brave, Edge et Vivaldi. Installe-en un et ouvre-le une fois, puis reviens ici."), h("div.row.end", null, cut));
    body.replaceChildren(h("p", null, "À faire une seule fois, dans le navigateur."),
      h("ol.steps", null,
        h("li", null, h("span", null, "Ouvre la page des extensions."), h("div.row", null, l.map((b) => h("button.quiet", { onclick: () => browser.open(b.id) }, icon("globe", 15), b.name))), h("small", null, "Si elle ne s'ouvre pas, ", h("button.copy", { onclick: async () => { await copyText(PAGE); toast("Adresse copiée : colle-la dans la barre du navigateur."); } }, "copie son adresse"), " et colle-la dans la barre du navigateur.")),
        h("li", null, h("span", null, "Active « Mode développeur », en haut à droite de cette page.")),
        h("li", null, h("span", null, "Glisse le dossier « Extension CreaNote » sur cette page."), h("div.row", null, h("button.quiet", { onclick: () => browser.open() }, icon("move", 15), "Montrer le dossier")))),
      h("p.waiting", { role: "status" }, "En attente du navigateur…"), what, h("div.row.end", null, cut));
  };
  const show = async () => {
    const s = await rpc("browser").catch(fail); if (!s || !body.isConnected) return;
    if (s.on && s.seen) return void body.replaceChildren(h("p.linked", { role: "status" }, icon("check", 16), "Ton navigateur est relié."),
      h("p", null, "Clique sur l'icône CreaNote du navigateur pour choisir un tableau et envoyer la page, une capture d'écran ou une image. Un clic droit sur une image, un texte ou une page l'envoie aussitôt dans le dernier tableau choisi. Tout arrive dans « À trier »."),
      what, h("div.row.end", null, cut, h("button.quiet", { onclick: link }, "Relier un autre navigateur")));
    if (s.on) return link();
    body.replaceChildren(h("p", null, "Envoie une image, une page ou un texte dans un tableau, en un clic depuis ton navigateur."), what, h("div.row.end", null, h("button.primary", { onclick: link }, icon("globe", 15), "Relier le navigateur")));
  };
  shown = show; show();
}
