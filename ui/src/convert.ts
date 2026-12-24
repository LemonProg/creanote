// Passer d'une note à une liste de tâches, et l'inverse.
import { Item, Op, S, edit, item, kids, plain, set, uid } from "./state";

type Run = [string, Record<string, any>];
/** Paragraphes d'un texte, avec leur mise en forme et le type de chaque bloc. */
export function lines(d: Run[]): { runs: Run[]; block: Record<string, any> }[] {
  const out: { runs: Run[]; block: Record<string, any> }[] = []; let runs: Run[] = [];
  for (const [t, a] of d) t.split("\n").forEach((part, i, all) => { if (part) runs.push([part, a]); if (i < all.length - 1) { out.push({ runs, block: a }); runs = []; } });
  if (runs.length) out.push({ runs, block: {} });
  return out;
}
const place = (v: Item) => Object.fromEntries(["x", "y", "z", "w", "in", "o", "color", "strip", "grp", "lock"].filter((k) => v[k] != null).map((k) => [k, v[k]]));
const inline = (a: Record<string, any>) => { const { k: _k, al: _a, in: _i, dn: _d, cm: _c, ...rest } = a; return rest; };

export function noteToTasks(id: string) {
  const v = item(id)!, l = lines(v.text?.d ?? []).filter((x) => x.runs.some(([t]) => t.trim())), list = uid(); if (!l.length) return null;
  // Un titre en première ligne devient celui de la liste.
  const head = l.length > 1 && /^h[12]$/.test(l[0].block.k) ? l.shift()! : null;
  const ops: Op[] = [{ o: "new", id: list, v: { type: "todo", ...place(v), ...(head ? { title: head.runs.map((r) => r[0]).join("") } : {}) } },
    ...l.map((x, i): Op => ({ o: "new", id: uid(), v: { type: "task", in: list, o: i + 1, ...(x.block.dn ? { done: true } : {}), ...(x.block.in ? { ind: Math.min(5, x.block.in) } : {}), text: { r: 0, d: [...x.runs.map(([t, a]) => [t, inline(a)]), ["\n", {}]] } } })),
    ...relink(id, list), ...set(id, { del: Date.now(), delBy: S.me.id })];
  edit(ops); return list;
}
export function tasksToNote(id: string) {
  const v = item(id)!, note = uid(), l = kids(id).map((i) => item(i)!).filter((t) => plain(t.text).trim()); if (!l.length) return null;
  const d: Run[] = v.title ? [[v.title, {}], ["\n", { k: "h2" }]] : [];
  for (const t of l) d.push(...lines(t.text.d).flatMap((x, i, all): Run[] => [...x.runs, ...(i < all.length - 1 ? [[" ", {}] as Run] : [])]), ["\n", { k: "check", ...(t.done ? { dn: true } : {}), ...(t.ind ? { in: t.ind } : {}) }]);
  edit([{ o: "new", id: note, v: { type: "note", ...place(v), text: { r: 0, d } } }, ...relink(id, note), ...set(id, { del: Date.now(), delBy: S.me.id })]); return note;
}
/** Lignes et commentaires attachés suivent la nouvelle carte. */
const relink = (from: string, to: string): Op[] => [...kids("").flatMap((i) => { const v = item(i)!; return v.type !== "line" ? [] : (["a", "b"] as const).filter((e) => v[e].id === from).flatMap((e) => set(i, { [e]: { ...v[e], id: to } })); }), ...kids("on:" + from).flatMap((i) => set(i, { on: to }))];
