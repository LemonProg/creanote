// Sur un téléphone, la page parle au cœur par un « worker » au lieu de l'application Mac.
type Wait = { ok: (v: any) => void; no: (e: Error) => void };
const waits = new Map<number, Wait>(), ears: ((e: any) => void)[] = [];
let n = 0, worker: Worker, last: any[] = [];

const ask = (m: any, move: Transferable[] = []) => new Promise<any>((ok, no) => { const id = ++n; waits.set(id, { ok, no }); worker.postMessage({ ...m, id }, move); });
export const rpc = (cmd: string, args: any) => ask({ cmd, args: JSON.stringify(args) });
export const addFile = async (f: Blob, name: string) => { const bytes = await f.arrayBuffer(); return ask({ name, bytes }, [bytes]); };
export function listen(f: (e: any) => void) { ears.push(f); last.splice(0).forEach(f); }

/** Une page à la fois : la base du téléphone n'accepte qu'un lecteur. */
const alone = () => new Promise<boolean>((done) => { navigator.locks.request("creanote", { ifAvailable: true }, (l) => { done(!!l); return l ? new Promise(() => {}) : undefined; }).catch(() => done(true)); });

async function shell() {
  const reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
  if (reg.waiting && navigator.serviceWorker.controller) {
    // Une version plus récente est prête : elle prend la place avant l'ouverture des données.
    await new Promise<void>((done) => { navigator.serviceWorker.addEventListener("controllerchange", () => done(), { once: true }); reg.waiting!.postMessage("remplace"); setTimeout(done, 4000); });
    location.reload(); await new Promise(() => {});
  }
  if (!navigator.serviceWorker.controller) await new Promise<void>((done) => { navigator.serviceWorker.addEventListener("controllerchange", () => done(), { once: true }); setTimeout(done, 15000); });
  navigator.serviceWorker.addEventListener("message", (e) => worker?.postMessage(e.data, [...e.ports]));
}

export async function boot(_?: string) {
  if (!("serviceWorker" in navigator) || !navigator.storage?.getDirectory || typeof OffscreenCanvas === "undefined") throw new Error("Ce navigateur est trop ancien pour CreaNote. Mets à jour ton téléphone, puis réessaie.");
  // Juste après une fermeture, l'ancienne page peut retenir la base un court instant.
  let free = await alone(); for (let i = 0; i < 6 && !free; i++) { await new Promise((r) => setTimeout(r, 400)); free = await alone(); }
  if (!free) throw new Error("CreaNote est déjà ouvert dans une autre page. Ferme-la, puis réessaie.");
  await shell();
  await new Promise<void>((ok, no) => {
    worker = new Worker("worker.js");
    worker.onerror = (e) => no(new Error(e.message || "CreaNote n'a pas pu démarrer."));
    worker.onmessage = ({ data: m }) => {
      if (m.event) { const e = JSON.parse(m.event); if (!ears.length) last.push(e); ears.forEach((f) => f(e)); }
      else if (m.ready) ok();
      else if (m.dead) no(new Error(m.dead));
      else { const w = waits.get(m.id); waits.delete(m.id); m.err !== undefined ? w?.no(new Error(m.err)) : w?.ok(JSON.parse(m.ok)); }
    };
  });
}
export const fileUrl = (hash: string, q: string) => "file/" + hash + q;
export const blob = async (hash: string) => (await fetch(fileUrl(hash, ""))).blob();
/** Une page web n'a pas de dossier Téléchargements : la feuille de partage propose Photos, Fichiers, Messages… */
export async function keep(b: Blob, name: string) {
  const f = new File([b], name, { type: b.type === "image/*" ? "image/png" : b.type });
  if (navigator.canShare?.({ files: [f] })) try { await navigator.share({ files: [f] }); return { name, shared: true }; } catch (e: any) { if (e?.name === "AbortError") return { name, shared: true, off: true }; }
  const a = document.createElement("a"), url = URL.createObjectURL(b); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  return { name };
}
/** Efface tout ce que CreaNote garde sur ce téléphone. */
export async function wipe() {
  worker?.terminate(); localStorage.clear();
  for (const k of await caches.keys()) if (k === "vignettes") await caches.delete(k);
  const dir: any = await navigator.storage.getDirectory();
  for (let i = 0; i < 20; i++) {
    let left = 0;
    for await (const k of dir.keys()) try { await dir.removeEntry(k, { recursive: true }); } catch { left++; }
    if (!left) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Tout n'a pas pu être effacé. Supprime l'application CreaNote de ton écran d'accueil.");
}
