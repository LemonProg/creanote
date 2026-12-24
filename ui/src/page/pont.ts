// Pont de la page web montrée à un visiteur : le même « worker » que sur téléphone, mais rien n'est gardé.
type Wait = { ok: (v: any) => void; no: (e: Error) => void };
const waits = new Map<number, Wait>(), ears: ((e: any) => void)[] = [];
let n = 0, worker: Worker, last: any[] = [];

const ask = (m: any) => new Promise<any>((ok, no) => { const id = ++n; waits.set(id, { ok, no }); worker.postMessage({ ...m, id }); });
export const rpc = (cmd: string, args: any) => ask({ cmd, args: JSON.stringify(args) });
export function listen(f: (e: any) => void) { ears.push(f); last.splice(0).forEach(f); }
const off = async (..._: any[]): Promise<any> => { throw new Error("Cette page est en lecture seule."); };
export { off as addFile, off as wipe };

export async function boot(code = "") {
  if (typeof OffscreenCanvas === "undefined" || typeof WebAssembly === "undefined") throw new Error("Ton navigateur est trop ancien pour cette page. Mets-le à jour, ou essaie avec un autre.");
  await new Promise<void>((ok, no) => {
    // Le code passe par le nom : il ne doit apparaître dans aucune adresse demandée au serveur.
    worker = new Worker("worker.js", { name: code });
    worker.onerror = (e) => no(new Error(e.message || "La page n'a pas pu s'ouvrir."));
    worker.onmessage = ({ data: m }) => {
      if (m.event) { const e = JSON.parse(m.event); if (e.t === "file") arrived(e.hash); if (!ears.length) last.push(e); ears.forEach((f) => f(e)); }
      else if (m.ready) ok();
      else if (m.dead) no(new Error(m.dead));
      else { const w = waits.get(m.id); waits.delete(m.id); m.err !== undefined ? w?.no(new Error(m.err)) : w?.ok(JSON.parse(m.ok)); }
    };
  });
}

// --- Fichiers ---------------------------------------------------------------------------
// Sans « service worker », l'image prend d'abord une adresse d'attente, remplacée quand le fichier est là.
const urls = new Map<string, string>(), asked = new Map<string, Set<string>>(), here = new Map<string, (() => void)[]>();
const read = (hash: string, w?: number) => new Promise<Blob | null>((ok) => { const c = new MessageChannel(); c.port1.onmessage = (e) => { c.port1.close(); ok(e.data?.data ?? null); }; worker.postMessage({ file: { hash, w } }, [c.port2]); });

export function fileUrl(hash: string, q: string) {
  const k = hash + q, had = urls.get(k); if (had) return had;
  const l = asked.get(hash) ?? new Set(); asked.set(hash, l);
  if (!l.has(q)) { l.add(q); load(hash, q); }
  return "data:," + k;
}
async function load(hash: string, q: string) {
  const p = new URLSearchParams(q), b = await read(hash, +(p.get("w") ?? 0) || undefined); if (!b) return;
  const k = hash + q, t = p.get("t"), url = URL.createObjectURL(t ? b.slice(0, b.size, t) : b); urls.set(k, url);
  document.querySelectorAll<HTMLImageElement>(`[src="${CSS.escape("data:," + k)}"]`).forEach((e) => { e.closest(".picture")?.classList.remove("missing"); e.src = url; });
}
function arrived(hash: string) { asked.get(hash)?.forEach((q) => load(hash, q)); here.get(hash)?.forEach((f) => f()); here.delete(hash); }
/** Le fichier entier, attendu s'il n'est pas encore là. */
export async function blob(hash: string): Promise<Blob> {
  for (;;) {
    const come = new Promise<void>((ok) => here.set(hash, [...(here.get(hash) ?? []), ok])), b = await read(hash);
    if (b) return b; await come;
  }
}
export async function keep(b: Blob, name: string) {
  const a = document.createElement("a"), url = URL.createObjectURL(b); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  return { name };
}
