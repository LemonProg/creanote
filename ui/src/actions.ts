// Actions proposées dans la recherche (⌘K ou ⌘F), en plus des tableaux et des cartes.
import type { Icon } from "./icons";
export type Action = { label: string; icon: Icon; key?: string; words?: string; when?: () => boolean; run: () => void };
export const ACTIONS: Action[] = [];
const fold = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’]/g, " ");
export function findActions(q: string) {
  const words = fold(q).split(/\s+/).filter(Boolean), all = ACTIONS.filter((a) => a.when?.() !== false);
  return all.filter((a) => { const t = " " + fold(a.label + " " + (a.words ?? "")); return words.every((w) => t.includes(" " + w)); });
}
