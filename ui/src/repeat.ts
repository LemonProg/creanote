// Terminer une tâche, et préparer la suivante quand elle se répète.
import { Item, Op, S, edit, emit, item, kids, orderAt, set, uid } from "./state";
import { dueLabel } from "./cards";

export const REPEATS: [string, string][] = [["", "Une seule fois"], ["d", "Chaque jour"], ["wd", "Du lundi au vendredi"], ["w", "Chaque semaine"], ["2w", "Toutes les deux semaines"], ["m", "Chaque mois"], ["y", "Chaque année"]];

/** Prochaine échéance après `due`, jamais dans le passé. L'heure est gardée, même au changement d'heure. */
export function nextDue(due: number, rep: string, now = Date.now()): number {
  const from = new Date(due), today = new Date(now).setHours(0, 0, 0, 0);
  for (let n = 1; ; n++) {
    const d = new Date(due);
    if (rep === "m" || rep === "y") {
      const months = from.getMonth() + n * (rep === "y" ? 12 : 1);
      // Le 31 devient le dernier jour des mois plus courts.
      d.setFullYear(from.getFullYear(), months, Math.min(from.getDate(), new Date(from.getFullYear(), months + 1, 0).getDate()));
    } else d.setDate(from.getDate() + n * (rep === "w" ? 7 : rep === "2w" ? 14 : 1));
    if (rep === "wd" && [0, 6].includes(d.getDay())) continue;
    if (+d >= today) return +d;
  }
}

/** Opérations pour cocher ou décocher une tâche. `o` : place de la suivante. */
export function finishOps(id: string, v: Item, o: number): { ops: Op[]; next: number | null } {
  if (v.done) return { ops: set(id, { done: null }), next: null };
  if (!v.rep || !v.due) return { ops: set(id, { done: true }), next: null };
  const { done: _, ...copy } = v, due = nextDue(v.due, v.rep);
  const again: Item = { ...copy, o, due, text: { r: 0, d: v.text?.d ?? [] }, ...(v.remind ? { remind: v.remind + due - v.due } : {}) };
  // Les réactions restent sur la tâche faite.
  for (const k of Object.keys(again)) if (k.startsWith("e:")) delete again[k];
  return { ops: [...set(id, { done: true, rep: null }), { o: "new", id: uid(), v: again }], next: due };
}
export const tellNext = (due: number | null) => { if (due) emit("toast", `C'est fait. Prochaine fois : ${dueLabel(due).toLowerCase()}`); };

export function toggleTask(id: string) {
  const v = item(id); if (!v || S.presenting) return;
  const { ops, next } = finishOps(id, v, orderAt(v.in, kids(v.in).indexOf(id) + 1));
  edit(ops); tellNext(next);
}
