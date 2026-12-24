// Le cœur Rust tourne ici, à part de l'écran, avec sa base de données dans le stockage du navigateur.
// @ts-ignore : fabriqué par wasm-bindgen.
import init, { speak, start, show, rpc, add_file, file } from "../../../telephone/pkg/creanote_telephone.js";

declare const PAGE: boolean;
const say = (m: any, move: Transferable[] = []) => (self as any).postMessage(m, move);
const why = (e: any) => String(e?.message ?? e);
let last: { hash: string; data: Uint8Array } | null = null;

/** Réduit une image à la largeur affichée : un téléphone ne garde pas dix photos pleine taille en mémoire. */
async function small(data: Uint8Array, w: number): Promise<Blob | null> {
  const gif = data[0] === 0x47 && data[1] === 0x49, png = data[0] === 0x89, jpg = data[0] === 0xff;
  if (gif) return null;
  const pic = await createImageBitmap(new Blob([data as any]));
  try {
    if (pic.width <= w) return null;
    const c = new OffscreenCanvas(w, Math.max(1, Math.round((pic.height * w) / pic.width))), x = c.getContext("2d")!;
    x.imageSmoothingQuality = "high"; x.drawImage(pic, 0, 0, c.width, c.height);
    return await c.convertToBlob({ type: png || !jpg ? "image/png" : "image/jpeg", quality: 0.82 });
  } finally { pic.close(); }
}
/** Répond à la page pour un fichier : entier, réduit, ou seulement un passage (vidéo, son). */
async function give({ hash, w, range }: any, port: MessagePort) {
  const data = last?.hash === hash ? last!.data : file(hash);
  if (!data) return port.postMessage(null);
  last = data.length > 1e6 && data.length < 1.5e8 ? { hash, data } : null;
  if (w) { const b = await small(data, w).catch(() => null); if (b) return port.postMessage({ data: b, small: true }); }
  const m = /^bytes=(\d*)-(\d*)$/.exec(range ?? "");
  if (!m) return port.postMessage({ data: new Blob([data as any]) });
  const n = data.length, a = m[1] ? +m[1] : Math.max(0, n - +m[2]), z = m[1] && m[2] ? Math.min(+m[2], n - 1) : n - 1;
  port.postMessage(a > z ? { bad: n } : { data: new Blob([data.slice(a, z + 1) as any]), range: `bytes ${a}-${z}/${n}` });
}

const ready = (async () => {
  const tell = (e: string) => say({ event: e });
  await init({ module_or_path: new URL(PAGE ? "../app/moteur.wasm" : "moteur.wasm", location.href) });
  speak(CREA_EN ? "en" : "fr");
  if (PAGE) show(self.name, location.origin, tell); else await start(tell);
})();
ready.then(() => say({ ready: true }), (e) => say({ dead: why(e) }));

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  try {
    await ready;
    if (m.file) return void (await give(m.file, e.ports[0]));
    const ok = m.bytes ? add_file(m.name, new Uint8Array(m.bytes)) : await rpc(m.cmd, m.args);
    say({ id: m.id, ok });
  } catch (x) { if (m.file) e.ports[0].postMessage(null); else say({ id: m.id, err: why(x) }); }
};
