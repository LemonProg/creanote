// « Mes tâches » : celles de tous les tableaux, rangées par échéance.
import { S, emit, item, send } from "./state";
import { h, modal } from "./dom";
import { icon } from "./icons";
import { dueLabel, face } from "./cards";
import { rpc } from "./api";
import { finishOps, tellNext, toggleTask } from "./repeat";

type Task = { b: string; item: string; body: string; due: number | null; remind: boolean; who: string | null; face?: { name: string; color: string }; done: boolean; title: string; ro: boolean };
let mine = false, past = false;

const midnight = (n = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return +d; };
const late = (t: Task) => { if (!t.due) return false; const d = new Date(t.due); return d.getHours() || d.getMinutes() ? t.due < Date.now() : t.due < midnight(); };
function groups(l: Task[]): [string, Task[]][] {
  const when = (t: Task) => (late(t) ? 0 : !t.due ? 4 : t.due < midnight(1) ? 1 : t.due < midnight(8) ? 2 : 3);
  return ["En retard", "Aujourd'hui", "Les 7 prochains jours", "Plus tard", "Sans échéance"].map((n, i) => [n, l.filter((t) => when(t) === i)]);
}

export async function openTasks() {
  if (document.querySelector(".modal.tasks-all")) return;
  const count = h("small"), bar = h("div.row.opts"), list = h("div.results");
  const m = modal("tasks-all", [h("header.row", null, h("h3", null, "Mes tâches"), count, h("button.quiet", { title: "Fermer", onclick: () => m.close() }, icon("x"))), bar, list]);
  let all: Task[] = [];
  const show = () => {
    const others = all.some((t) => t.who && t.who !== S.me.id), todo = all.filter((t) => !t.done);
    if (!others) mine = false;
    const seen = (past ? all.filter((t) => t.done) : todo).filter((t) => !mine || t.who === S.me.id), over = todo.filter(late).length;
    count.textContent = `${todo.length} à faire${over ? `, ${over} en retard` : ""}`;
    const tab = (name: string, on: boolean, run: () => void) => h("button", { class: on ? "on" : "", "aria-pressed": String(on), onclick: () => { run(); show(); } }, name);
    bar.replaceChildren(tab("À faire", !past, () => (past = false)), tab("Faites cette semaine", past, () => (past = true)), ...(others ? [tab("Assignées à moi", mine, () => (mine = !mine))] : []));
    const row = (t: Task) => h("div.taskrow" + (t.done ? ".done" : ""), { "data-task": t.item },
      h("button.box", { role: "checkbox", "aria-checked": String(t.done), "aria-label": t.done ? "Remettre à faire" : "Terminer", disabled: t.ro, onclick: () => tick(t) }, t.done ? icon("check", 12) : null),
      h("button.res", { onclick: () => { m.close(); emit("open", t.b, t.item); } }, h("span", null, h("b", null, t.body), h("small", null, t.title || "Sans titre"))),
      t.face ? face(t.face) : null, t.due ? h("span.chip" + (late(t) && !t.done ? ".late" : ""), null, icon(t.remind ? "bell" : "calendar", 11), dueLabel(t.due)) : null);
    const parts = past ? [["", seen] as [string, Task[]]] : groups(seen);
    list.replaceChildren(...parts.filter(([, l]) => l.length).flatMap(([n, l]) => [n ? h("h4", null, `${n} (${l.length})`) : "", ...l.map(row)]),
      ...(seen.length ? [] : [h("p.empty", null, past ? "Rien de terminé ces sept derniers jours." : mine ? "Aucune tâche ne t'est assignée." : "Rien à faire. Les listes de tâches de tous tes tableaux se retrouvent ici, avec leurs échéances.")]));
  };
  const load = async () => { const at = list.scrollTop; try { all = await send("tasks"); show(); list.scrollTop = at; } catch (e: any) { emit("toast", e.message); } };
  const tick = async (t: Task) => {
    if (t.b === S.board.id && item(t.item)) toggleTask(t.item);
    else {
      // La carte est sur un tableau fermé : on part de son état enregistré.
      const v = (await rpc("items", { b: t.b, ids: [t.item] }))[t.item];
      if (v) { const { ops, next } = finishOps(t.item, v, (v.o ?? 0) + 1e-3); await send("apply", { groups: [{ b: t.b, ops }] }).catch((e) => emit("toast", e.message)); tellNext(next); }
    }
    await load();
  };
  await load();
}
