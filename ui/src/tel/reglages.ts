// Réglages et état de la synchronisation, version téléphone.
import { S, saveMe, saveSettings } from "../state";
import { rpc, wipe } from "../api";
import { h, plural, modal } from "../dom";
import { fail } from "../panels";
import { size } from "../cards";

async function waiting(): Promise<string> {
  const p = await rpc("pending"), l = [p.boards && plural(p.boards, "% tableau modifié", "% tableaux modifiés"), p.files && plural(p.files, "% fichier", "% fichiers")].filter(Boolean);
  return l.join(" et ");
}
/** Ce que dit le point de couleur en haut de l'écran. */
export async function openStatus(status: string) {
  const w = await waiting().catch(() => ""), m = modal("state", [h("h3", null, status === "online" ? (w ? "Envoi en cours" : "Tout est à jour") : status === "refused" ? "Le serveur refuse la connexion" : "Hors ligne"),
    h("p", null, w ? `Pas encore envoyé : ${w}. ${status === "online" ? "Garde CreaNote ouvert un instant." : "Rouvre CreaNote quand tu auras du réseau : l'envoi reprend tout seul."}` : status === "online" ? "Ce que tu vois ici est aussi sur ton Mac." : "Tout ce que tu as fait ici est déjà parti. Tu peux continuer : la suite partira à la reconnexion."),
    h("p.note", null, "Un téléphone n'envoie rien quand CreaNote est fermé."), h("div.row.end", null, h("button.primary", { onclick: () => m.close() }, "D'accord"))]);
}
export async function openSettings() {
  const s = S.settings, n = h<HTMLInputElement>("input.field.big", { value: S.me.name, placeholder: "Ton nom" });
  const save = (color = S.me.color) => { const name = n.value.trim(); if (name !== S.me.name || color !== S.me.color) saveMe({ name, color }).catch(fail); }; n.onchange = () => save();
  const light = (e: MouseEvent) => { const b = e.currentTarget as HTMLElement; b.parentElement!.querySelector(".on")?.classList.remove("on"); b.classList.add("on"); };
  const place = h("p.note", null, "…"), colors = ["#0F6B5C", "#C8553D", "#3B5B92", "#8154C7", "#B7791F", "#B83280", "#2B7A3D", "#4A5568"];
  const m = modal("settings", [h("h3", null, "Réglages"), h("div.form", null, h("label", null, "Nom", n),
    h("div.swatches", null, colors.map((c) => h("button.dot", { "aria-label": c, class: c === S.me.color ? "on" : "", style: { "--c": c }, onclick: (e: MouseEvent) => { light(e); save(c); } }))),
    h("h4", null, "Apparence"), h("div.seg", null, ([["auto", "Automatique"], ["light", "Clair"], ["dark", "Sombre"]] as const).map(([v, t]) => h("button", { class: (s.theme ?? "auto") === v ? "on" : "", onclick: (e: MouseEvent) => { light(e); saveSettings({ theme: v }); } }, t))),
    h("h4", null, "Sur ce téléphone"), place, h("div.row", null, h("button.quiet.danger", { onclick: () => { m.close(); leave(); } }, "Effacer CreaNote d'ici")))], () => save());
  const e = await navigator.storage.estimate().catch(() => ({ usage: 0 })), kept = await navigator.storage.persisted?.().catch(() => false), w = await waiting().catch(() => "");
  place.textContent = `CreaNote occupe ${size(e.usage ?? 0)}. ${w ? `Pas encore envoyé : ${w}.` : "Tout est envoyé."} ${kept ? "" : "Si la place manque ou si tu n'ouvres pas CreaNote pendant longtemps, le téléphone peut effacer cette copie ; celle de ton Mac reste."}`;
}
async function leave() {
  const w = await waiting().catch(() => "");
  const m = modal("confirm", [h("h3", null, "Effacer CreaNote de ce téléphone ?"), h("p", null, w ? `Attention : ${w} n'ont pas encore été envoyés à ton Mac et seraient perdus.` : "Tes tableaux restent sur ton Mac. Tu pourras relier ce téléphone à nouveau."), h("p.note", null, "Sur ton Mac, retire aussi cet appareil de la liste « Mes appareils »."),
    h("div.row.end", null, h("button.quiet", { onclick: () => m.close() }, "Annuler"), h("button.primary.danger", { onclick: async () => { try { await wipe(); location.reload(); } catch (e) { fail(e); } } }, "Effacer"))]);
}
