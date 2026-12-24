// Mes appareils : active la synchronisation, relie un téléphone par QR code, en retire un.
import qrcode from "qrcode-generator";
import { rpc, copyText } from "./api";
import { h, modal, toast } from "./dom";
import { icon, Icon } from "./icons";
import { fail } from "./panels";
import { dueLabel } from "./cards";

type Device = { key: string; name: string; mac: boolean; at: number; here: boolean };
type Board = { id: string; title: string; color?: string; icon?: string; kept: boolean };

/** QR code en noir sur blanc, même en mode sombre : certains lecteurs n'aiment pas l'inverse. */
function code(text: string) {
  const q = qrcode(0, "L"); // un écran ne s'abîme pas : des carrés plus gros valent mieux que la correction
  q.addData(text); q.make();
  const n = q.getModuleCount(), m = 4, c = h<HTMLCanvasElement>("canvas.qr", { role: "img", "aria-label": "QR code" }), k = 8;
  c.width = c.height = (n + m * 2) * k; const x = c.getContext("2d")!;
  x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let s = 0; s < n; s++) if (q.isDark(r, s)) x.fillRect((s + m) * k, (r + m) * k, k, k);
  return c;
}
/** Les tableaux de l'accueil, avec le choix de les garder sur ce Mac. */
function choice(boards: Board[], live: boolean) {
  if (!boards.length) return null;
  return h("div.keep", null, boards.map((b) => h("label.check", null,
    h("input", { type: "checkbox", checked: !b.kept, onchange: async (e: Event) => {
      const i = e.target as HTMLInputElement;
      try { await rpc("keep_here", { b: b.id, on: !i.checked }); if (live) toast(i.checked ? `« ${b.title || "Sans titre"} » part vers tes appareils.` : `« ${b.title || "Sans titre"} » ne reste que sur ce Mac.`); } catch (x) { i.checked = !i.checked; fail(x); }
    } }), h("span.mini", { "data-color": b.color ?? "bleu" }, icon((b.icon ?? "board") as Icon, 15)), h("span", null, b.title || "Sans titre"))));
}

export async function openDevices() {
  const body = h("div.form"), m = modal("devices", [h("h3", null, "Mes appareils"), body]);
  const show = async () => {
    const i = await rpc("devices");
    if (!body.isConnected) return;
    if (i.account) return list(i); offer(i);
  };
  const offer = (i: any) => {
    const go = h("button.primary", { onclick: async () => {
      go.setAttribute("disabled", ""); go.textContent = "Activation…";
      try { await rpc("sync_start", { name: "Mac" }); await show(); link(); } catch (e) { fail(e); show(); }
    } }, "Activer");
    body.replaceChildren(h("p", null, "Retrouve tes tableaux sur ton téléphone. Ce que tu changes d'un côté apparaît de l'autre."),
      h("ul.facts", null, h("li", null, "Tes tableaux sont chiffrés sur ce Mac avant de partir vers le serveur de partage, qui ne peut pas les lire."), h("li", null, "Seuls les appareils que tu relies toi-même ont la clé. Il n'y a ni e-mail, ni mot de passe.")),
      ...(i.boards.length ? [h("h4", null, "Tableaux à synchroniser"), choice(i.boards, false)!, h("p.note", null, "Décoche ceux qui doivent rester sur ce Mac seulement. Tu pourras changer d'avis.")] : []),
      h("div.row.end", null, go));
  };
  const list = (i: any) => {
    const row = (d: Device) => h("div.row", null, icon(d.mac ? "computer" : "phone", 18), h("span", null, d.name || "Appareil", h("small", null, d.here ? "cet appareil" : ` relié ${dueLabel(d.at).toLowerCase()}`)), d.here ? null : h("button.quiet.danger", { onclick: () => drop(d) }, "Retirer"));
    body.replaceChildren(h("div.people", null, i.list.map(row)), h("div.row", null, h("button.primary", { onclick: link }, icon("phone", 15), "Relier un téléphone")),
      ...(i.boards.length ? [h("h4", null, "Tableaux synchronisés"), choice(i.boards, true)!, h("p.note", null, "Un tableau décoché s'efface de tes autres appareils et reste sur ce Mac. Une copie chiffrée peut rester sur ton serveur.")] : []));
  };
  const link = async () => {
    const i = await rpc("devices"), page = `${i.relay}/app/`, known = i.list.length;
    const back = h("button.quiet", { onclick: () => { clearInterval(watch); show(); } }, "Retour");
    const second = () => {
      const box = h("div.qrbox", null, h("button.primary", { onclick: async () => { try { const l = await rpc("phone_link"); box.replaceChildren(code(l)); copy.hidden = false; copy.onclick = async () => { await copyText(l); toast("Code copié. Ne le donne à personne."); }; } catch (e) { fail(e); } } }, "Afficher le code"));
      const copy = h("button.quiet", { hidden: true }, icon("copy", 15), "Copier le code");
      body.replaceChildren(h("h4", null, "2. Relie-le"), h("p", null, "Dans CreaNote sur ton téléphone, touche « Scanner le code », puis vise cet écran."), box,
        h("p.note", null, "Ce code ouvre tous tes tableaux. Ne le montre qu'à ton téléphone et n'en garde pas de photo."), h("div.row.end", null, copy, h("button.quiet", { onclick: first }, "Étape précédente"), back));
    };
    const first = () => body.replaceChildren(h("h4", null, "1. Installe CreaNote sur ton téléphone"), h("p", null, "Vise ce code avec l'appareil photo de ton téléphone. La page qui s'ouvre explique comment poser CreaNote sur ton écran d'accueil."), h("div.qrbox", null, code(page)),
      h("p.note", null, `Ou tape cette adresse dans son navigateur : ${page.replace("https://", "")}`), h("div.row.end", null, back, h("button.primary", { onclick: second }, "C'est installé")));
    // Dès que le téléphone se présente, la fenêtre le dit.
    const watch = setInterval(async () => {
      if (!body.isConnected) return clearInterval(watch);
      const n = await rpc("devices").catch(() => null); if (!n || n.list.length <= known) return;
      clearInterval(watch); toast(`« ${n.list[n.list.length - 1].name} » est relié. Tes tableaux arrivent dessus.`); show();
    }, 1500);
    first();
  };
  const drop = (d: Device) => {
    const go = h("button.primary.danger", { onclick: async () => {
      go.setAttribute("disabled", ""); no.setAttribute("disabled", ""); go.textContent = "Changement de clé…";
      try {
        const r = await rpc("device_drop", { key: d.key });
        toast(r.late.length ? `« ${d.name} » est retiré, sauf de : ${r.late.map((x: any) => x ?? "tes tableaux privés").join(", ")}. Réessaie dans un moment.` : `« ${d.name} » n'a plus accès à tes tableaux.`);
      } catch (e) { fail(e); }
      show();
    } }, "Retirer"), no = h("button.quiet", { onclick: show }, "Retour");
    body.replaceChildren(h("b", null, `Retirer « ${d.name} » ?`), h("ul.facts", null, h("li", null, "Il ne recevra plus rien, et CreaNote y efface tes tableaux à sa prochaine connexion."), h("li", null, "S'il ne se reconnecte jamais, ce qu'il avait déjà reçu y reste."), h("li", null, "Dans les projets partagés, les anciennes invitations cessent de marcher et tu devras peut-être en envoyer de nouvelles."), h("li", null, "Un projet partagé par quelqu'un d'autre garde sa clé : demande à cette personne d'annuler ses invitations."), h("li", null, "Tes autres appareils continuent sans rien faire.")), h("div.row.end", null, no, go));
  };
  show().catch(fail);
}
