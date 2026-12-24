// Fonctions exécutées un instant dans la page ouverte, seulement après un clic de la personne.
// Chacune part seule dans la page : elle ne peut rien utiliser d'autre que ce qu'elle contient.

/** Titre, description, image principale, texte sélectionné et images de la page. */
export function lire() {
  const meta = (...l) => l.map((n) => document.querySelector(`meta[property="${n}"],meta[name="${n}"]`)?.content?.trim()).find(Boolean) ?? "";
  // Certains sites changent de page sans refaire ces indications : elles décrivent alors la page d'avant.
  let sure = true;
  try { const u = new URL(meta("og:url")), ici = new URL(location.href); sure = u.pathname === ici.pathname && [...u.searchParams].every(([k, v]) => ici.searchParams.get(k) === v); } catch {}
  const abs = (u) => { try { const x = new URL(u, document.baseURI); return /^https?:$/.test(x.protocol) ? x.href : ""; } catch { return ""; } };
  const vues = new Map();
  for (const i of document.images) {
    const src = i.currentSrc || i.src, r = i.getBoundingClientRect();
    if (/^(https?:|data:image\/|blob:)/.test(src) && src.length < 2e6 && i.naturalWidth >= 120 && i.naturalHeight >= 90 && r.width > 40 && !vues.has(src)) vues.set(src, { src, alt: i.alt.slice(0, 120) });
    if (vues.size === 40) break;
  }
  return {
    url: location.href, title: (sure && meta("og:title", "twitter:title")) || document.title, desc: sure ? meta("og:description", "description", "twitter:description") : "",
    image: sure ? abs(meta("og:image", "twitter:image")) : "", selection: String(getSelection()).trim(), images: [...vues.values()],
  };
}

/** Octets d'une image, si la page a le droit de les lire. */
export async function prendre(src) {
  try {
    const r = await fetch(src); if (!r.ok) return null;
    const b = await r.blob(); if (b.size > 20e6 || !/^image\//.test(b.type)) return null;
    return await new Promise((ok) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = () => ok(null); f.readAsDataURL(b); });
  } catch { return null; }
}

/** Place d'une image à l'écran, pour la découper dans une capture quand le site refuse de la donner. */
export async function cadrer(src) {
  const el = [...document.images].find((i) => (i.currentSrc || i.src) === src); if (!el) return null;
  const dedans = (r) => r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
  if (!dedans(el.getBoundingClientRect())) el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  await new Promise((ok) => setTimeout(ok, 150));
  const r = el.getBoundingClientRect(), x = Math.max(0, r.left), y = Math.max(0, r.top), w = Math.min(innerWidth, r.right) - x, h = Math.min(innerHeight, r.bottom) - y;
  return w > 8 && h > 8 ? { x, y, w, h, de: innerWidth } : null;
}

/** Petit mot de confirmation. Il ne nomme aucun tableau, et la page ne peut pas le lire. */
export function dire(texte) {
  const hote = document.createElement("div"), d = document.createElement("div");
  hote.style.cssText = "all:initial;position:fixed;top:18px;right:18px;z-index:2147483647;pointer-events:none";
  d.style.cssText = "font:600 14px -apple-system,system-ui,sans-serif;background:#0f6b5c;color:#fff;padding:10px 16px;border-radius:9px;box-shadow:0 6px 20px rgba(0,0,0,.28)";
  d.textContent = texte; hote.attachShadow({ mode: "closed" }).append(d); document.documentElement.append(hote);
  setTimeout(() => hote.remove(), 2200);
}
