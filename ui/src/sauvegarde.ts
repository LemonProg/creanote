// Sauvegarde automatique : réglage, code de secours, restauration.
import { h, plural, modal, toast } from "./dom";
import { copyText, pickFolder, restart, rpc } from "./api";
import { emit, send } from "./state";
import { when } from "./versions";

const fail = (e: any) => toast(e?.message ?? String(e));
type Status = { dir: string | null; code: string | null; running: boolean; error: string | null; here: boolean; inside: boolean; at: number | null; missing: number | null };
let shown: ((pct?: number) => void) | null = null;
/** Le cœur annonce le début, l'avancement et la fin. */
export const backupMoved = (pct?: number) => shown?.(pct);
const lost = (n: number) => (n ? plural(n, " Un fichier n'a pas pu être récupéré.", " % fichiers n'ont pas pu être récupérés.") : "");

function showCode(code: string, fresh: boolean) {
  const m = modal("backup-code", [h("h3", null, "Ton code de secours"), h("div.form", null,
    h("p", null, "Il ouvre ta sauvegarde sur un autre Mac. Range-le ailleurs que sur ce Mac et sur ce disque, par exemple dans l'app Mots de passe."),
    h("output.code", { "aria-label": "Code de secours" }, code),
    h("p.note", null, "Sans ce code, personne ne peut lire la sauvegarde. Si tu perds le Mac et le code, elle est perdue aussi. Ici, tu peux le revoir à tout moment dans les réglages."),
    h("div.row.end", null, h("button.quiet", { onclick: async () => { await copyText(code); toast("Code copié."); } }, "Copier le code"), h("button.primary", { onclick: () => m.close() }, fresh ? "Je l'ai rangé" : "Fermer")))]);
}

/** Section des réglages, tenue à jour pendant une sauvegarde. */
export function backupSection(close: () => void) {
  const box = h("div.autobackup"), btn = (t: string, run: () => any) => h("button.quiet", { onclick: run }, t);
  const start = async () => {
    try {
      const dir = await pickFolder(); if (!dir) return;
      const had = (await rpc("backup")).code, s: Status = await rpc("backup_start", { dir }); draw(s); if (!had) showCode(s.code!, true);
    } catch (e) { fail(e); }
  };
  const stop = () => { const c = modal("confirm", [h("h3", null, "Arrêter la sauvegarde automatique ?"), h("p", null, "La copie déjà faite reste dans son dossier, et ton code l'ouvre toujours."), h("div.row.end", null, h("button.quiet", { onclick: () => c.close() }, "Annuler"), h("button.primary.danger", { onclick: async () => { c.close(); try { draw(await rpc("backup_stop")); } catch (e) { fail(e); } } }, "Arrêter"))]); };
  const draw = (s: Status, pct?: number) => {
    const restore = btn("Restaurer", () => { close(); openRestore(s); });
    if (!s.dir) return box.replaceChildren(h("div.row.backup", null, h("small", null, "Copie tous tes tableaux et leurs fichiers, chiffrés, sur un disque externe ou dans un autre dossier. CreaNote s'en occupe seul, au plus une fois par heure quand quelque chose a changé."), h("button.quiet", { onclick: start }, "Choisir un dossier"), restore));
    const say = s.running ? `Sauvegarde en cours${pct ? ` : ${pct} %` : "…"}` : s.error ?? (s.here ? "" : "Disque débranché, ou dossier déplacé. La sauvegarde reprendra dès que tu le rebrancheras.");
    box.replaceChildren(h("div.row.backup", null,
      h("b", { role: "status" }, s.at ? `Dernière sauvegarde : ${when(s.at).toLowerCase()}` : s.running ? "Première sauvegarde" : "Pas encore de sauvegarde"),
      say ? h("small", { class: s.error && !s.running ? "danger" : "" }, say) : null,
      s.missing && !s.running ? h("small.danger", null, plural(s.missing, "Un fichier manque : pas encore arrivé sur ce Mac, ou trop gros pour ce disque.", "% fichiers manquent : pas encore arrivés sur ce Mac, ou trop gros pour ce disque.")) : null,
      h("small.where", { title: s.dir }, s.dir),
      s.inside ? h("small", null, "Ce dossier est sur le même disque que CreaNote : il ne protège ni d'une panne ni d'un vol, sauf si un service comme iCloud Drive le copie ailleurs.") : null,
      s.running ? null : btn("Sauvegarder maintenant", () => rpc("backup_now").then(draw).catch((e) => { fail(e); refresh(); })), btn("Voir le code", () => showCode(s.code!, false)), restore, btn("Changer de dossier", start), btn("Arrêter", stop)));
  };
  const refresh = (pct?: number) => { if (!box.isConnected) { shown = null; return; } rpc("backup").then((s) => draw(s, pct)).catch(fail); };
  shown = refresh; rpc("backup").then((s) => draw(s)).catch(fail);
  return box;
}

export function openRestore(s?: Status) {
  let dir = s?.dir ?? "";
  const where = h("small.where", null, dir || "Aucun dossier choisi"), code = h<HTMLInputElement>("input.field.big", { placeholder: "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX", autocomplete: "off", spellcheck: "false", value: s?.code ?? "" }), body = h("div.form");
  const m = modal("restore", [h("h3", null, "Restaurer une sauvegarde"), body], () => { shown = null; });
  const pick = async () => { try { const d = await pickFolder(); if (d) { dir = d; where.textContent = d; } } catch (e) { fail(e); } };
  const first = () => body.replaceChildren(h("form.form", { onsubmit: async (e: Event) => {
    e.preventDefault(); if (!dir) { await pick(); if (!dir) return; }
    try { second(await rpc("restore_list", { dir, code: code.value })); } catch (x) { fail(x); }
  } }, h("label", null, "Dossier de la sauvegarde", h("div.row", null, h("button.quiet", { type: "button", onclick: pick }, "Choisir"), where)), h("label", null, "Code de secours", code), h("div.row.end", null, h("button.primary", null, "Continuer"))));
  const second = (r: { list: { root: string; at: number }[]; whole: boolean }) => {
    const sel = h<HTMLSelectElement>("select.field.big", { "aria-label": "Sauvegarde" }, r.list.map((v, i) => h("option", { value: String(i) }, when(v.at)))), say = h("p.note", { role: "status" });
    const go = h("button.primary", { onclick: async () => {
      const v = r.list[+sel.value]; go.setAttribute("disabled", ""); sel.disabled = true; say.textContent = "Restauration en cours…"; shown = (pct) => { if (pct) say.textContent = `Restauration en cours : ${pct} %`; };
      try {
        const done = await send("restore", { root: v.root, at: v.at, code: code.value, title: `Sauvegarde du ${new Date(v.at).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}` });
        shown = null;
        if (!done.whole) { m.close(); emit("open", done.id); toast(`Une copie de tes tableaux est sur ton accueil.${lost(done.missing)}`); return; }
        body.replaceChildren(h("p", null, `Tout est prêt.${lost(done.missing)} CreaNote doit se relancer pour ouvrir tes tableaux.`), h("div.row.end", null, h("button.primary", { onclick: () => restart() }, "Relancer CreaNote")));
      } catch (e) { fail(e); go.removeAttribute("disabled"); sel.disabled = false; say.textContent = ""; }
    } }, "Restaurer");
    body.replaceChildren(h("label", null, "Quelle sauvegarde ?", sel),
      h("p", null, r.whole ? "Ce Mac est encore vide : tout reprendra sa place, y compris tes projets partagés et tes réglages. À faire seulement si l'ancien Mac ne sert plus." : "Tes tableaux d'aujourd'hui ne changent pas. Ceux de la sauvegarde arrivent en copie, dans un tableau à part sur ton accueil."),
      say, h("div.row.end", null, h("button.quiet", { onclick: first }, "Retour"), go));
  };
  first();
}

/** Au lancement : une sauvegarde bloquée depuis une semaine ne doit pas passer inaperçue. */
export async function backupReminder(see: () => void) {
  const s: Status | null = await rpc("backup").catch(() => null);
  if (!s?.dir || (s.here && !s.error) || (s.at && Date.now() - s.at < 7 * 864e5)) return;
  toast(s.at ? `Dernière sauvegarde : ${when(s.at).toLowerCase()}. Branche ton disque de sauvegarde.` : "Ta sauvegarde automatique n'a pas encore pu se faire. Branche ton disque.", { label: "Voir", run: see });
}
