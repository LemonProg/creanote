// Premiers écrans du téléphone : installation, liaison par QR code, attente des tableaux.
import jsQR from "jsqr";
import { boot, rpc, wipe } from "../api";
import { listen } from "./pont";
import { h, Kid, toast } from "../dom";
export { fingers, keyboard, grab, choose, many } from "./doigts";
export { openSettings, openStatus } from "./reglages";
import { icon } from "../icons";

const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const installed = () => matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;
const why = (e: any) => e?.message ?? String(e);
let prompt: any = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); prompt = e; document.querySelector(".welcome")?.dispatchEvent(new Event("installable")); });

const page = h("div.welcome");
const put = (...k: Kid[]) => page.replaceChildren(h("div.wcard", null, h("img", { src: "icone-192.png", alt: "", width: "72", height: "72" }), ...k));

/** Ouvre la base du téléphone, puis le relie s'il est neuf. Ne rend la main qu'avec des tableaux à montrer. */
export async function enter() {
  document.body.classList.add("phone"); if (IOS) document.body.classList.add("ios");
  document.body.append(page);
  // Sur iPhone, Safari et l'application de l'écran d'accueil ne partagent rien : relier ici ne servirait à rien.
  if (IOS && !installed()) { install(); await new Promise(() => {}); }
  put(h("p", null, "Ouverture…"));
  try { await boot(); } catch (e) { put(h("h1", null, "CreaNote ne peut pas s'ouvrir"), h("p", null, why(e)), h("button.primary", { onclick: () => location.reload() }, "Réessayer")); await new Promise(() => {}); }
  navigator.storage.persist?.().catch(() => {});
  const i = await rpc("init");
  if (i.gone) { await removed(); return; }
  if (!i.account) await pairing();
  await arrival();
  page.remove();
  const wake = () => { if (!document.hidden) rpc("wake").catch(() => {}); };
  document.addEventListener("visibilitychange", wake); addEventListener("online", wake); addEventListener("pageshow", wake);
}

function install() {
  put(h("h1", null, "Pose CreaNote sur ton écran d'accueil"), h("ol.steps", null,
    h("li", null, "Touche le bouton Partager de Safari", h("span.key", null, icon("send", 18))), h("li", null, "Choisis « Sur l'écran d'accueil »", h("span.key", null, icon("plus", 18))), h("li", null, "Ouvre CreaNote depuis ton écran d'accueil")),
    h("p.note", null, "Tu relieras ton Mac une fois dans l'application."));
}

/** Rend la main une fois le téléphone relié. */
function pairing(): Promise<void> {
  return new Promise((done) => {
    const name = IOS ? (/iPad/.test(navigator.userAgent) || navigator.platform === "MacIntel" ? "iPad" : "iPhone") : "Téléphone Android";
    const go = async (link: string) => {
      const m = /creanote:\/\/telephone\/[\w.-]+/.exec(link)?.[0];
      if (!m) throw new Error(/creanote:\/\/rejoindre/.test(link) ? "C'est une invitation à un projet. Il faut le code de ton Mac : Réglages, Mes appareils." : "Ce code n'est pas celui de CreaNote.");
      await rpc("pair", { link: m, name }); document.querySelectorAll(".toast").forEach((t) => t.remove()); done();
    };
    const start = () => {
      const add = h("button.quiet", { hidden: installed() || !prompt, onclick: async () => { prompt?.prompt(); await prompt?.userChoice; prompt = null; add.hidden = true; } }, icon("phone", 16), "Installer sur l'écran d'accueil");
      page.addEventListener("installable", () => { add.hidden = installed(); });
      put(h("h1", null, "Relie ton téléphone"), h("p", null, "Sur ton Mac, ouvre CreaNote, puis Réglages, Mes appareils et « Relier un téléphone »."),
        h("button.primary", { onclick: scan }, icon("scan", 18), "Scanner le code"), h("button.quiet", { onclick: paste }, "Coller le code"), add,
        h("p.note", null, "Tes tableaux arrivent chiffrés. Seuls tes appareils ont la clé."));
    };
    const paste = () => {
      const i = h<HTMLInputElement>("input.field.big", { placeholder: "creanote://telephone/…", autocapitalize: "off", autocomplete: "off", spellcheck: "false" });
      put(h("h1", null, "Coller le code"), h("form.form", { onsubmit: async (e: Event) => { e.preventDefault(); try { await go(i.value); } catch (x) { toast(why(x)); } } }, i, h("button.primary", null, "Relier")), h("button.quiet", { onclick: start }, "Retour")); i.focus();
    };
    const scan = async () => {
      const video = h<HTMLVideoElement>("video", { playsinline: "", muted: true }), c = document.createElement("canvas"), x = c.getContext("2d", { willReadFrequently: true })!;
      let live = true, stream: MediaStream | null = null, busy = false, said = "", turn = 0;
      const stop = () => { live = false; stream?.getTracks().forEach((t) => t.stop()); };
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } } }); }
      catch { toast("CreaNote n'a pas accès à l'appareil photo. Autorise-le dans les réglages du téléphone, ou colle le code."); return start(); }
      put(h("h1", null, "Vise l'écran de ton Mac"), h("div.scan", null, video, h("i")), h("button.quiet", { onclick: () => { stop(); start(); } }, "Annuler"));
      video.srcObject = stream; await video.play().catch(() => {});
      const look = async () => {
        if (!live) return;
        if (video.videoWidth && !busy) {
          // Le carré visible à l'écran, puis son centre de plus près : un code loin de l'appareil reste lisible.
          const w = video.videoWidth, t = video.videoHeight, side = Math.round(Math.min(w, t) * [1, 0.7, 0.45][turn++ % 3]), out = c.width = c.height = Math.min(1000, Math.max(side, 720));
          x.drawImage(video, (w - side) / 2, (t - side) / 2, side, side, 0, 0, out, out);
          const r = jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: "dontInvert" });
          if (r?.data && r.data !== said) { busy = true; said = r.data; try { await go(r.data); stop(); return; } catch (e) { toast(why(e)); } busy = false; }
        }
        setTimeout(look, 120);
      };
      look();
    };
    start();
  });
}

/** Le premier remplissage : attend l'accueil, sans bloquer si le réseau manque. */
async function arrival() {
  const { home } = await rpc("init");
  const here = async () => ((await rpc("open", { id: home })).items && Object.keys((await rpc("open", { id: home })).items).length) || localStorage.getItem("arrive");
  if (await here()) return;
  const skip = h("button.quiet", { hidden: true }, "Ouvrir quand même");
  put(h("h1", null, "Tes tableaux arrivent"), h("div.spin"), h("p", null, "Garde CreaNote ouvert pendant la première réception."), skip);
  await new Promise<void>((ok) => {
    skip.onclick = () => ok(); setTimeout(() => { skip.hidden = false; }, 8000);
    listen((e) => { if (e.t === "sync" && e.status === "online") setTimeout(ok, 400); });
    const t = setInterval(async () => { if (await here()) { clearInterval(t); ok(); } }, 400);
  });
  localStorage.setItem("arrive", "1");
}

/** Retiré depuis le Mac : rien ne reste ici. */
export async function removed() {
  document.body.append(page); document.body.classList.remove("ready"); put(h("p", null, "Effacement…"));
  let note = "Tes tableaux ont été effacés d'ici. Ils sont toujours sur ton Mac.";
  try { await wipe(); } catch (e) { note = why(e); }
  put(h("h1", null, "Ce téléphone a été retiré"), h("p", null, note), h("button.primary", { onclick: () => location.reload() }, "Relier à nouveau"));
  await new Promise(() => {});
}
