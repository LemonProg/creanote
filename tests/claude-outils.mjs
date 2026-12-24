// Parle à CreaNote comme le fait Claude, par le vrai relais MCP, avec un storyboard d'exemple.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const root = new URL("..", import.meta.url).pathname;

export function claude(dir) {
  const k = spawn(root + "target/debug/creanote-dev", ["--mcp", dir], { stdio: ["pipe", "pipe", "inherit"] }), wait = new Map(); let n = 0;
  createInterface({ input: k.stdout }).on("line", (l) => { const r = JSON.parse(l); wait.get(r.id)?.(r); });
  const ask = (method, params = {}) => new Promise((ok) => { const id = ++n; wait.set(id, ok); k.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  const raw = async (name, args = {}) => (await ask("tools/call", { name, arguments: args })).result;
  const use = async (name, args) => { const r = await raw(name, args), t = r.content[0].text; if (r.isError) throw new Error(t); try { return JSON.parse(t); } catch { return t; } };
  return { ask, raw, use, stop: () => k.stdin.end() };
}
export const svg = (inside, w = 1600, h = 900) => `<svg viewBox="0 0 ${w} ${h}">${inside}</svg>`;
const sky = (a, b) => `<defs><linearGradient id="c" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1600" height="900" fill="url(#c)"/>`;
export const PLANS = [
  { dessin: svg(sky("#f6d9a8", "#e9915f") + `<circle cx="1120" cy="470" r="90" fill="#fff3d6"/><path d="M0 560L380 380 700 540 1010 400 1600 600V900H0Z" fill="#6d5a7b"/><path d="M0 700Q500 600 1600 720V900H0Z" fill="#3a3350"/><path d="M640 900L770 690H800L900 900Z" fill="#d9a77b"/><g fill="#1c1829"><circle cx="785" cy="640" r="15"/><path d="M770 660h30l8 62h-46z"/></g>`), cadrage: "Plan large", mouvement: "Fixe", duree: "4 s", description: "Au lever du jour, une silhouette marche seule vers les montagnes.", son: "Vent léger, pas sur le gravier" },
  { dessin: svg(sky("#e9915f", "#b2566a") + `<path d="M430 900Q440 640 640 600L620 470Q600 250 800 230 1000 250 980 470L960 600Q1160 640 1170 900Z" fill="#2a2238"/><path d="M660 420Q700 400 740 420M860 420Q900 400 940 420" stroke="#f6d9a8" stroke-width="10" fill="none"/>`), cadrage: "Gros plan", mouvement: "Travelling avant", duree: "3 s", description: "Elle s'arrête et lève les yeux.", dialogue: "On y est presque." },
  { dessin: svg(sky("#8fb7cf", "#dfe9ea") + `<path d="M200 900L640 260 800 430 980 180 1500 900Z" fill="#51667a"/><path d="M640 260L560 380 640 350 700 330ZM980 180L890 300 990 280 1070 310Z" fill="#fff"/><path d="M700 900Q900 700 820 600T960 420" stroke="#f3e3c3" stroke-width="12" stroke-dasharray="30 22" fill="none"/>`), cadrage: "Contre-plongée", mouvement: "Panoramique vertical", duree: "5 s", description: "Le sommet apparaît, le chemin serpente jusqu'en haut." },
  { cadrage: "Insert", duree: "2 s", description: "La carte froissée dans sa main. **À dessiner ensemble.**" },
];
