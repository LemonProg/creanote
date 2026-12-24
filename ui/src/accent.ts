// Couleur de l'application : celle que la personne a choisie, ajustée pour rester lisible en clair comme en sombre.
import { rgb } from "./cards";

type C = number[];
const lum = (c: C) => { const [r, g, b] = c.map((x) => (x /= 255) <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: C, b: C) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (a: C, b: C, t: number) => a.map((x, i) => Math.round(x + (b[i] - x) * t));
const css = (c: C) => `rgb(${c.join(",")})`;
const WHITE = [255, 255, 255], BLACK = [0, 0, 0];
const VARS = ["--accent", "--accent-soft", "--on-accent"];

export function paint(color: string) {
  const root = document.documentElement;
  // Le vert d'origine a ses propres réglages dans la feuille de style.
  if (!/^#[\da-f]{6}$/i.test(color) || color.toUpperCase() === "#0F6B5C") return VARS.forEach((v) => root.style.removeProperty(v));
  const dark = root.dataset.theme === "dark", own = rgb(color);
  // Fonds de la feuille de style (--card en sombre, --chrome en clair) sur lesquels l'accent sert de texte.
  const under = dark ? [34, 41, 47] : [247, 249, 250], need = dark ? 5.5 : 4.6;
  let c = own;
  for (let t = 0; t < 1 && ratio(c, under) < need; t += 0.02) c = mix(own, dark ? WHITE : BLACK, t);
  const set = [c, mix(c, under, dark ? 0.76 : 0.84), dark ? mix(c, BLACK, 0.86) : WHITE];
  VARS.forEach((v, i) => root.style.setProperty(v, css(set[i])));
}
