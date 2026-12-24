// Pont vers le cœur Rust : commandes Tauri dans l'application, « worker » sur téléphone, HTTP local en développement.
import * as tel from "@pont";
declare const TEL: boolean, PAGE: boolean;
/** Version téléphone : décidé à la fabrication, rien de l'autre version n'y est embarqué. */
export const phone = TEL;
/** Page web montrée par lien : on y regarde un seul tableau, sans rien garder. */
export const page = PAGE;
const T = TEL ? undefined : (window as any).__TAURI__;
export const native = !!T;

async function http(url: string, body: BodyInit) {
  const r = await (await fetch(url, { method: "POST", body })).json();
  if ("err" in r) throw new Error(r.err);
  return r.ok;
}
export async function rpc(cmd: string, args: any = {}): Promise<any> {
  if (TEL) return tel.rpc(cmd, args);
  if (!T) return http("/rpc/" + cmd, JSON.stringify(args));
  try { return await T.core.invoke("rpc", { cmd, args }); } catch (e) { throw new Error(String(e)); }
}
async function bytes(cmd: string, name: string, data: Blob | Uint8Array): Promise<any> {
  const buf = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
  if (!T) return http(`/bytes/${cmd}?name=${encodeURIComponent(name)}`, buf as any);
  try { return await T.core.invoke("bytes", buf, { headers: { cmd, name: encodeURIComponent(name) } }); } catch (e) { throw new Error(String(e)); }
}
export const addFile = (f: Blob, name: string) => (TEL ? tel.addFile(f, name) : bytes("add_file", name, f));
/** Recrée les tableaux d'une archive `.creanote`. */
export const openArchive = (f: Blob) => bytes("archive", "", f);
export const saveBytes = (name: string, d: Blob | Uint8Array) => (TEL ? tel.keep(d instanceof Blob ? d : new Blob([d as any]), name) : bytes("save", name, d));
/** Enregistre un fichier d'une carte hors de CreaNote. */
export const saveCopy = async (hash: string, name: string) => (TEL ? tel.keep(await tel.blob(hash), name) : rpc("save_copy", { hash, name }));

export function listen(f: (e: any) => void) {
  if (TEL) return tel.listen(f);
  if (T) { T.event.listen("core", (e: any) => f(e.payload)); return; }
  const open = () => {
    const ws = new WebSocket(`ws://${location.host}/events`);
    ws.onmessage = (e) => f(JSON.parse(e.data));
    ws.onclose = () => setTimeout(open, 1000);
  };
  open();
}
export const fileUrl = (hash: string, w?: number, mime?: string) => {
  const q = new URLSearchParams();
  if (w) q.set("w", String(w));
  if (mime) q.set("t", mime);
  if (PAGE) return tel.fileUrl(hash, q.size ? "?" + q : "");
  return (T ? "creafile://localhost/" : TEL ? "file/" : "/file/") + hash + (q.size ? "?" + q : "");
};
export function openExternal(url: string) {
  if (!/^(https?|mailto):/i.test(url)) return;
  if (T) T.core.invoke("open_external", { target: url }); else window.open(url, "_blank", "noopener");
}
export function openFile(hash: string, name: string) {
  if (T) T.core.invoke("open_file", { hash, name }); else if (TEL) saveCopy(hash, name).catch(() => {}); else window.open(fileUrl(hash), "_blank");
}
/** Lien d'invitation ouvert depuis le système. */
export const pendingLink = (): Promise<string | null> => (T ? T.core.invoke("pending") : Promise.resolve(null));
/** Propose l'extension CreaNote à l'application Claude. */
export const linkClaude = async () => { if (!T) return; try { await T.core.invoke("link_claude"); } catch (e) { throw new Error(String(e)); } };
export const claudeCommand = (): Promise<string> => (T ? T.core.invoke("claude_command") : Promise.resolve("creanote-dev --mcp"));
/** Extension du navigateur : la range sur ce Mac et rend la liste des navigateurs trouvés. */
export const browser = {
  link: (): Promise<{ id: string; name: string }[]> => (T ? T.core.invoke("browser_link").catch((e: any) => { throw new Error(String(e)); }) : rpc("browser_on", { on: true }).then(() => [{ id: "essai", name: "Navigateur d'essai" }])),
  unlink: (): Promise<void> => (T ? T.core.invoke("browser_unlink").catch((e: any) => { throw new Error(String(e)); }) : rpc("browser_on", { on: false })),
  /** Page des extensions de ce navigateur ; sans navigateur, le dossier à y glisser. */
  open: (id?: string) => T?.core.invoke("browser_open", { id }).catch(() => {}),
};
export const nativeZoom = (factor: number) => T?.core.invoke("zoom", { factor });
export async function copyText(t: string) {
  try { await navigator.clipboard.writeText(t); return; } catch {}
  const a = document.createElement("textarea"), was = document.activeElement as HTMLElement | null;
  a.value = t; a.style.cssText = "position:fixed;opacity:0"; document.body.append(a); a.select(); document.execCommand("copy"); a.remove(); was?.focus?.({ preventScroll: true });
}
export const reveal = (path: string) => T?.core.invoke("reveal", { path });
/** Tout est enregistré : l'application peut se fermer. */
export const settled = () => T?.core.invoke("settled");
/** Dossier choisi dans la fenêtre du système, ou rien si la personne renonce. */
export const pickFolder = async (): Promise<string | null> => { if (!T) return prompt("Dossier de sauvegarde"); try { return await T.core.invoke("pick_folder"); } catch (e) { throw new Error(String(e)); } };
/** Relance l'application, une fois la saisie enregistrée. */
export const restart = () => (T ? T.core.invoke("restart") : location.reload());
/** Mises à jour, seulement dans l'application. */
export const update = {
  version: (): Promise<string> => T.core.invoke("version"),
  check: (): Promise<{ version: string; notes?: string; misplaced: boolean } | null> => T.core.invoke("update_check").catch((e: any) => { throw new Error(String(e)); }),
  install: (): Promise<void> => T.core.invoke("update_install").catch((e: any) => { throw new Error(String(e)); }),
};
/** Téléphone : ouvre la base, ou l'efface. */
export const boot = tel.boot, wipe = tel.wipe;
