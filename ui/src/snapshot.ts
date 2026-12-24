// Export PNG et PDF : redessine le tableau affiché dans un canvas, sans service extérieur.
import { S, kids, item } from "./state";
import { rpc, saveBytes } from "./api";
import { bounds, stage, make } from "./canvas";
import { WIDTH } from "./cards";
import { h } from "./dom";

const px = (s: string) => parseFloat(s) || 0;
const clear = (c: string) => !c || c === "transparent" || /, 0\)$/.test(c) || c.endsWith("/ 0)");

async function paint(ctx: CanvasRenderingContext2D, el: Element, o: DOMRect, dir: "all") {
  const st = getComputedStyle(el), r = el.getBoundingClientRect();
  if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return;
  const x = r.left - o.left, y = r.top - o.top, w = r.width, hh = r.height;
  ctx.save();
  ctx.globalAlpha *= +st.opacity;
  if (el instanceof SVGSVGElement) { await drawSvg(ctx, el, x, y, w, hh); ctx.restore(); return; }
  const rad = [st.borderTopLeftRadius, st.borderTopRightRadius, st.borderBottomRightRadius, st.borderBottomLeftRadius].map((v) => (v.endsWith("%") ? (px(v) / 100) * w : px(v)));
  const shape = () => { ctx.beginPath(); ctx.roundRect(x, y, w, hh, rad); };
  if (!clear(st.backgroundColor)) { ctx.fillStyle = st.backgroundColor; if (st.boxShadow !== "none" && el.classList.contains("card")) { ctx.shadowColor = "rgba(20,30,40,.16)"; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2; } shape(); ctx.fill(); ctx.shadowColor = "transparent"; }
  for (const [side, x1, y1, x2, y2] of [["Top", x, y, x + w, y], ["Right", x + w, y, x + w, y + hh], ["Bottom", x, y + hh, x + w, y + hh], ["Left", x, y, x, y + hh]] as const) {
    const bw = px((st as any)[`border${side}Width`]), c = (st as any)[`border${side}Color`];
    if (bw && (st as any)[`border${side}Style`] !== "none" && !clear(c)) { ctx.strokeStyle = c; ctx.lineWidth = bw; ctx.beginPath(); const i = bw / 2; ctx.moveTo(x1 + (side === "Left" ? i : side === "Right" ? -i : 0), y1 + (side === "Top" ? i : side === "Bottom" ? -i : 0)); ctx.lineTo(x2 + (side === "Left" ? i : side === "Right" ? -i : 0), y2 + (side === "Top" ? i : side === "Bottom" ? -i : 0)); ctx.stroke(); }
  }
  if (st.overflow !== "visible") { shape(); ctx.clip(); }
  if (el instanceof HTMLImageElement) {
    if (el.complete && el.naturalWidth) {
      const rot = /rotate\((-?\d+)deg\)/.exec(el.style.transform)?.[1];
      ctx.translate(x + w / 2, y + hh / 2);
      let dw = w, dh = hh;
      if (rot) { ctx.rotate((+rot * Math.PI) / 180); if (+rot % 180) [dw, dh] = [hh, w]; }
      if (st.objectFit === "cover") { const k = Math.max(dw / el.naturalWidth, dh / el.naturalHeight), sw = dw / k, sh = dh / k; ctx.drawImage(el, (el.naturalWidth - sw) / 2, (el.naturalHeight - sh) / 2, sw, sh, -dw / 2, -dh / 2, dw, dh); }
      else ctx.drawImage(el, -dw / 2, -dh / 2, dw, dh);
    }
    ctx.restore(); return;
  }
  if (el instanceof HTMLInputElement) {
    if (el.type === "checkbox") { ctx.strokeStyle = st.color; ctx.strokeRect(x + 1, y + 1, w - 2, hh - 2); if (el.checked) { ctx.beginPath(); ctx.moveTo(x + 3, y + hh / 2); ctx.lineTo(x + w / 2, y + hh - 4); ctx.lineTo(x + w - 3, y + 3); ctx.stroke(); } }
    else if (el.value) { ctx.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`; ctx.fillStyle = st.color; ctx.textBaseline = "middle"; const c = st.textAlign === "center"; ctx.textAlign = c ? "center" : "left"; ctx.fillText(el.value, c ? x + w / 2 : x + px(st.paddingLeft), y + hh / 2); }
    ctx.restore(); return;
  }
  const mk = getComputedStyle(el, "::before");
  if (mk.content && mk.content !== "none" && el.classList.contains("b") && /\b(ul|ol|check)\b/.test(el.className)) {
    ctx.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`; ctx.fillStyle = st.color; ctx.textBaseline = "top";
    const all = [...el.parentElement!.children]; let n = 1;
    if (el.classList.contains("ol")) for (let i = all.indexOf(el) - 1; i >= 0 && all[i].classList.contains("ol"); i--) if ((all[i] as any).dataset.in === (el as any).dataset.in) n++;
    ctx.fillText(el.classList.contains("ul") ? "•" : el.classList.contains("ol") ? n + "." : (el as any).dataset.dn ? "☑" : "☐", x + px(st.paddingLeft) - 18, y + 3);
  }
  for (const c of el.childNodes) {
    if (c.nodeType === 3 && c.textContent!.trim()) drawText(ctx, c as Text, st, o);
    else if (c.nodeType === 1) await paint(ctx, c as Element, o, dir);
  }
  ctx.restore();
}
/** Le navigateur a déjà coupé les lignes : on lit la position de chacune. */
function drawText(ctx: CanvasRenderingContext2D, t: Text, st: CSSStyleDeclaration, o: DOMRect) {
  const s = t.data, range = document.createRange();
  ctx.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`; ctx.fillStyle = st.color; ctx.textBaseline = "alphabetic"; ctx.textAlign = "left";
  const m = ctx.measureText("Hg"), up = m.fontBoundingBoxAscent, down = m.fontBoundingBoxDescent;
  let from = 0, top: DOMRect | null = null;
  const flush = (to: number) => {
    if (!top || to <= from) return;
    const line = s.slice(from, to).replace(/\s+$/, ""), y = top.top - o.top + top.height / 2 + (up - down) / 2, x = top.left - o.left;
    ctx.fillText(line, x, y);
    if (/underline|line-through/.test(st.textDecorationLine)) { const w = ctx.measureText(line).width, ly = st.textDecorationLine.includes("underline") ? y + 2 : y - up * 0.3; ctx.fillRect(x, ly, w, 1); }
  };
  for (let i = 0; i < s.length; ) {
    const n = i + (s.codePointAt(i)! > 0xffff ? 2 : 1);
    range.setStart(t, i); range.setEnd(t, n);
    const r = range.getClientRects()[0];
    if (r && r.width) { if (!top) { top = r; from = i; } else if (r.top > top.top + top.height * 0.6) { flush(i); top = r; from = i; } }
    i = n;
  }
  flush(s.length);
}
async function drawSvg(ctx: CanvasRenderingContext2D, el: SVGSVGElement, x: number, y: number, w: number, hh: number) {
  const vb = el.viewBox.baseVal, cs = getComputedStyle(el), v = (n: Element, k: string) => getComputedStyle(n).getPropertyValue(k);
  if (vb && vb.width) { ctx.translate(x, y); ctx.scale(w / vb.width, hh / vb.height); ctx.translate(-vb.x, -vb.y); }
  for (const p of el.querySelectorAll("path,circle,rect,line,polyline")) {
    const d = p.getAttribute("d"), path = new Path2D(d ?? ""), a = (k: string) => +(p.getAttribute(k) ?? 0);
    if (p.classList.contains("hit") || p.classList.contains("knob")) continue;
    if (p.tagName === "circle") path.arc(a("cx"), a("cy"), a("r"), 0, 7); else if (p.tagName === "rect") path.roundRect(a("x"), a("y"), a("width"), a("height"), a("rx")); else if (p.tagName === "line") { path.moveTo(a("x1"), a("y1")); path.lineTo(a("x2"), a("y2")); }
    const f = v(p, "fill"), s = v(p, "stroke");
    if (f && f !== "none") { ctx.fillStyle = f; ctx.fill(path); }
    if (s && s !== "none") { ctx.strokeStyle = s; ctx.lineWidth = px(v(p, "stroke-width")); ctx.lineCap = "round"; ctx.lineJoin = "round"; const da = v(p, "stroke-dasharray"); ctx.setLineDash(da === "none" ? [] : da.split(/[ ,]+/).map(px)); ctx.stroke(path); }
  }
  void cs;
}

export async function render(max: number): Promise<HTMLCanvasElement> {
  const ids = kids(""), b = bounds(ids);
  if (!b) throw new Error("Ce tableau est vide.");
  // Rendu complet hors écran : les cartes éloignées ne sont pas dans la page.
  const host = h("div.world.offscreen", { style: { width: b.w + "px", height: b.h + "px" } });
  const wrap = h("div.stage.offstage", null, host);
  document.body.append(wrap);
  try {
    for (const id of ids) { const v = item(id)!; if (v.type === "line") continue; const el = make(id); el.classList.remove("sel"); el.style.cssText += `;transform:none;left:${(v.x ?? 0) - b.x}px;top:${(v.y ?? 0) - b.y}px;z-index:${v.z ?? 0};width:${v.type === "table" ? "max-content" : (v.view === "card" ? v.w ?? 300 : v.w ?? WIDTH[v.type]) + "px"}`; if (v.type === "swatch") el.style.setProperty("--h", (v.h ?? 130) + "px"); host.append(el); }
    await Promise.all([...host.querySelectorAll("img")].map((i) => i.decode().catch(() => {})));
    await new Promise((r) => setTimeout(r, 120));
    const pad = 40, W = b.w + pad * 2, H = b.h + pad * 2, k = Math.min(max / Math.max(W, H), 3, Math.sqrt(1.2e8 / (W * H)));
    const c = document.createElement("canvas"); c.width = Math.round(W * k); c.height = Math.round(H * k);
    const ctx = c.getContext("2d")!; ctx.scale(k, k); ctx.fillStyle = getComputedStyle(stage).backgroundColor; ctx.fillRect(0, 0, W, H); ctx.translate(pad, pad);
    const svgLines = stage.querySelector("svg.lines")!, o = host.getBoundingClientRect();
    ctx.save(); ctx.translate(-b.x, -b.y); await drawSvg(ctx, svgLines as SVGSVGElement, 0, 0, 0, 0); ctx.restore();
    for (const el of [...host.children].sort((a, z) => +(a as HTMLElement).style.zIndex - +(z as HTMLElement).style.zIndex)) await paint(ctx, el, o, "all");
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (const t of stage.querySelectorAll<HTMLElement>(".linetag")) { const x = px(t.style.left) - b.x, y = px(t.style.top) - b.y, st = getComputedStyle(t); ctx.font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`; const w = ctx.measureText(t.textContent!).width + 14; ctx.fillStyle = st.backgroundColor; ctx.beginPath(); ctx.roundRect(x - w / 2, y - 11, w, 22, 6); ctx.fill(); ctx.fillStyle = st.color; ctx.fillText(t.textContent!, x, y); }
    return c;
  } finally { wrap.remove(); }
}
const blob = (c: HTMLCanvasElement, t: string, q?: number) => new Promise<Blob>((r, x) => c.toBlob((b) => (b ? r(b) : x(new Error("Image trop grande."))), t, q));

export async function exportImage(format: "png" | "pdf" | "pdf-large") {
  const name = S.board.meta.title || "Tableau";
  const c = await render(format === "png" ? 8000 : format === "pdf" ? 5000 : 10000);
  if (format === "png") return saveBytes(name + ".png", await blob(c, "image/png"));
  return saveBytes(name + ".pdf", pdf(new Uint8Array(await (await blob(c, "image/jpeg", 0.92)).arrayBuffer()), c.width, c.height, format === "pdf" ? 842 : 2384));
}
/** PDF d'une page contenant l'image du tableau. `long` : grand côté, en points. */
function pdf(jpg: Uint8Array, w: number, hh: number, long: number) {
  const k = long / Math.max(w, hh), W = (w * k).toFixed(2), H = (hh * k).toFixed(2), enc = new TextEncoder(), parts: Uint8Array[] = [], at: number[] = [];
  let n = 0;
  const add = (x: string | Uint8Array) => { const b = typeof x === "string" ? enc.encode(x) : x; parts.push(b); n += b.length; };
  const obj = (i: number, s: string) => { at[i] = n; add(`${i} 0 obj\n${s}\nendobj\n`); };
  add("%PDF-1.4\n");
  obj(1, "<</Type/Catalog/Pages 2 0 R>>"); obj(2, "<</Type/Pages/Kids[3 0 R]/Count 1>>");
  obj(3, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Contents 4 0 R/Resources<</XObject<</I 5 0 R>>>>>>`);
  const s = `q ${W} 0 0 ${H} 0 0 cm /I Do Q`; obj(4, `<</Length ${s.length}>>stream\n${s}\nendstream`);
  at[5] = n; add(`5 0 obj\n<</Type/XObject/Subtype/Image/Width ${w}/Height ${hh}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpg.length}>>stream\n`); add(jpg); add("\nendstream\nendobj\n");
  const x = n; add(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((i) => String(at[i]).padStart(10, "0") + " 00000 n \n").join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`);
  return new Blob(parts as BlobPart[]);
}
export const exportText = (format: string, it?: string) => rpc("export", { b: S.board.id, format, item: it });
