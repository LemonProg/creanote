// Mini-carte : visible quand le tableau dépasse l'écran.
import { S, item, kids, on, saveSettings } from "./state";
import { h, track } from "./dom";
import { applyView, bounds, geometry, rect, stage } from "./canvas";

const W = 176, H = 112, PAD = 6;
const box = h<HTMLCanvasElement>("canvas.minimap.ctl", { title: "Plan du tableau", hidden: true });
stage.append(box);
let raf = 0, map = { x: 0, y: 0, k: 1 };
const soon = () => { raf ||= requestAnimationFrame(() => { raf = 0; draw(); }); };
const view = () => ({ x: -S.view.x / S.view.z, y: -S.view.y / S.view.z, w: stage.clientWidth / S.view.z, h: stage.clientHeight / S.view.z });

function draw() {
  if (!S.board || S.settings.minimap === false || S.presenting) { box.hidden = true; return; }
  const all = kids(""), b = bounds(all.filter((i) => item(i)?.type !== "line")), v = view();
  box.hidden = !b || (b.x >= v.x - 4 && b.y >= v.y - 4 && b.x + b.w <= v.x + v.w + 4 && b.y + b.h <= v.y + v.h + 4);
  if (box.hidden || !b) return;
  const d = Math.min(2, devicePixelRatio), c = box.getContext("2d")!, css = getComputedStyle(document.documentElement), col = (n: string) => css.getPropertyValue(n).trim();
  if (box.width !== W * d) { box.width = W * d; box.height = H * d; }
  // Le cadre englobe les cartes et ce qu'on voit, sans s'étirer à l'infini si on s'éloigne.
  const far = 1.5 * Math.max(b.w, b.h, v.w, v.h), x0 = Math.max(b.x - far, Math.min(b.x, v.x)), y0 = Math.max(b.y - far, Math.min(b.y, v.y)), x1 = Math.min(b.x + b.w + far, Math.max(b.x + b.w, v.x + v.w)), y1 = Math.min(b.y + b.h + far, Math.max(b.y + b.h, v.y + v.h));
  const k = Math.min((W - PAD * 2) / (x1 - x0), (H - PAD * 2) / (y1 - y0));
  map = { x: x0 - (W / k - (x1 - x0)) / 2, y: y0 - (H / k - (y1 - y0)) / 2, k };
  c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, W, H);
  c.strokeStyle = col("--faint"); c.lineWidth = 0.8;
  const plain = col("--faint"), tint = new Map<string, string>();
  for (const i of all) {
    const q = item(i)!;
    if (q.type === "line") { const g = geometry(q); c.beginPath(); c.moveTo((g.a.x - map.x) * k, (g.a.y - map.y) * k); c.lineTo((g.b.x - map.x) * k, (g.b.y - map.y) * k); c.stroke(); continue; }
    const r = rect(i); if (!r) continue;
    const name = q.color ?? (q.type === "board" ? S.board.infos[q.ref]?.color ?? "bleu" : "");
    if (name && !tint.has(name)) tint.set(name, col("--dot-" + name) || plain);
    c.fillStyle = q.type === "swatch" ? q.hex : tint.get(name) ?? plain; c.globalAlpha = q.type === "column" ? 0.45 : 0.85;
    c.fillRect((r.x - map.x) * k, (r.y - map.y) * k, Math.max(1.5, r.w * k), Math.max(1.5, r.h * k));
  }
  c.globalAlpha = 1; c.strokeStyle = col("--accent"); c.lineWidth = 1.5;
  c.strokeRect(Math.max(1, (v.x - map.x) * k), Math.max(1, (v.y - map.y) * k), Math.min(W - 2, v.w * k), Math.min(H - 2, v.h * k));
}
box.addEventListener("pointerdown", (e) => {
  if (e.button) return; e.preventDefault(); e.stopPropagation();
  // L'échelle reste celle du début du geste, sinon le plan fuirait sous le pointeur.
  const m = { ...map }, r = box.getBoundingClientRect(), z = r.width / W;
  const go = (p: PointerEvent, smooth = false) => { const x = m.x + (p.clientX - r.left) / z / m.k, y = m.y + (p.clientY - r.top) / z / m.k; S.view.x = stage.clientWidth / 2 - x * S.view.z; S.view.y = stage.clientHeight / 2 - y * S.view.z; applyView(smooth); };
  go(e, true); track(e, (p) => go(p), () => {});
});
box.addEventListener("dblclick", (e) => e.stopPropagation());
for (const e of ["view", "items", "settings", "chrome", "me"]) on(e, soon);
export const toggleMinimap = () => saveSettings({ minimap: S.settings.minimap === false });
