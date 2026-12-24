// Proposer la nouvelle version : une fois au lancement, ou à la demande dans les réglages.
import { h, modal, toast } from "./dom";
import { openExternal, update } from "./api";
import { S } from "./state";
import * as C from "./canvas";

export const SITE = "https://creanote-relais.lemonprog.workers.dev";
let bar: HTMLProgressElement | null = null;
export const updateProgress = (pct: number) => { if (bar) bar.value = pct; };

type Found = NonNullable<Awaited<ReturnType<typeof update.check>>>;
function show(u: Found) {
  if (document.querySelector(".modal.update")) return;
  const say = h("p.note", { role: "status" }, "CreaNote se relance tout seul à la fin. Tes tableaux ne bougent pas.");
  const later = h("button.quiet", { onclick: () => m.close() }, "Plus tard");
  const go = h("button.primary", { onclick: async () => {
    go.setAttribute("disabled", ""); later.setAttribute("disabled", "");
    bar = h<HTMLProgressElement>("progress", { max: 100, value: 0, "aria-label": "Téléchargement" });
    say.replaceChildren("Installation en cours…", bar);
    try { await C.stopEdit(); await update.install(); } catch (e: any) {
      say.textContent = e.message; go.textContent = "Réessayer"; go.removeAttribute("disabled"); later.removeAttribute("disabled");
      if (!m.box.isConnected) toast(e.message);
    }
  } }, "Installer et relancer");
  const m = modal("update", [h("h3", null, `CreaNote ${u.version} est disponible`),
    u.notes ? h("p.news", null, u.notes) : null,
    ...(u.misplaced
      ? [h("p.note", null, "CreaNote n'est pas encore dans le dossier Applications, donc il ne peut pas se mettre à jour seul. Télécharge la nouvelle version et glisse-la dans Applications."), h("div.row.end", null, later, h("button.primary", { onclick: () => { openExternal(SITE); m.close(); } }, "Télécharger"))]
      : [say, h("div.row.end", null, later, go)])]);
}

export async function proposeUpdate() {
  if (S.settings.updates === false) return;
  const u = await update.check().catch(() => null); if (!u) return;
  // Ne coupe ni une saisie ni une fenêtre déjà ouverte.
  const busy = () => S.presenting || document.querySelector(".modal,.pop") || (document.activeElement as HTMLElement)?.matches("input,textarea,[contenteditable=true]");
  while (busy()) await new Promise((r) => setTimeout(r, 1000));
  show(u);
}

/** Ligne des réglages : version installée et recherche à la demande. */
export function updateRow() {
  const v = h("span", null, "CreaNote"), b = h("button.quiet", { onclick: async () => {
    b.setAttribute("disabled", "");
    try { const u = await update.check(); u ? show(u) : toast("CreaNote est à jour."); } catch (e: any) { toast(e.message); }
    b.removeAttribute("disabled");
  } }, "Chercher une mise à jour");
  update.version().then((x) => { v.textContent = `CreaNote ${x}`; });
  return h("div.row.version", null, v, b);
}
