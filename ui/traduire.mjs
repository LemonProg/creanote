// Fabrique l'anglais à partir du français écrit dans le code : chaque texte connu de anglais.json devient
// un choix entre les deux langues (`CREA_EN ? "…" : "…"`). Un texte d'interface sans traduction arrête la fabrication.
// Dans anglais.json, {0}, {1}… sont les morceaux variables, dans l'ordre du français. `false` : rien à traduire.
import { transform } from "esbuild";
import { parse } from "acorn";
import { full } from "acorn-walk";
import { readFileSync } from "node:fs";

const dico = JSON.parse(readFileSync(new URL("anglais.json", import.meta.url), "utf8"));
/** Du texte pour une personne : un accent, une majuscule suivie de minuscules, ou plusieurs mots. */
const lisible = (t) => /[À-ÿœŒ«’]/.test(t.replaceAll("©", "")) || (/^[A-Z][a-z]+(['’ ,.:]|$)/.test(t) && !/^(Arrow|Enter|Escape|Backspace|Delete|Tab|Meta|Shift|Alt|Control|Home|End|Page|Mod-)/.test(t));
const vus = new Set();

export function textes(code) {
  const liste = [];
  full(parse(code, { ecmaVersion: "latest", sourceType: "module" }), (n) => {
    if (n.type === "Literal" && typeof n.value === "string") liste.push({ n, cle: n.value, morceaux: [] });
    else if (n.type === "TemplateLiteral") liste.push({ n, cle: n.quasis.map((q, i) => (i ? `{${i - 1}}` : "") + q.value.cooked).join(""), morceaux: n.expressions });
    // Ni les noms de propriétés, ni les imports.
    else if (n.type === "Property" && !n.computed) n.key.exclu = true;
    else if (/^(Import|Export.*)Declaration$/.test(n.type) && n.source) n.source.exclu = true;
    else if (n.type === "TaggedTemplateExpression") n.quasi.exclu = true;
  });
  return liste.filter((x) => !x.n.exclu);
}
const echappe = (t) => t.replace(/[\\`]|\$(?=\{)/g, "\\$&");

export function traduit(code, fichier) {
  const liste = textes(code).filter(({ cle }) => {
    if (cle in dico) { vus.add(cle); return dico[cle] !== false; }
    if (lisible(cle)) throw new Error(`Texte sans anglais dans ${fichier} : ${JSON.stringify(cle)}. Ajoute-le à ui/anglais.json.`);
    return false;
  }).sort((a, b) => a.n.start - b.n.start || b.n.end - a.n.end);
  // Un morceau variable peut contenir d'autres textes : on descend avant de recoller.
  const rendre = (debut, fin) => {
    let out = "", i = debut;
    for (const x of liste) {
      if (x.n.start < i || x.n.end > fin || (x.n.start === debut && x.n.end === fin && x.fait)) continue;
      x.fait = true;
      const parts = x.morceaux.map((e) => rendre(e.start, e.end));
      const fr = x.morceaux.length ? "`" + x.n.quasis.map((q, k) => (k ? "${" + parts[k - 1] + "}" : "") + q.value.raw).join("") + "`" : JSON.stringify(x.cle);
      const en = "`" + dico[x.cle].split(/(\{\d+\})/).map((s) => { const m = s.match(/^\{(\d+)\}$/); return m && parts[m[1]] != null ? "${" + parts[m[1]] + "}" : echappe(s); }).join("") + "`";
      out += code.slice(i, x.n.start) + `(CREA_EN?${en}:${fr})`; i = x.n.end;
    }
    return out + code.slice(i, fin);
  };
  return rendre(0, code.length);
}
/** Avant tout le reste du programme : la langue choisie dans les réglages, sinon celle du système. */
export const LANGUE = `var CREA_EN=(()=>{let l=globalThis.CREANOTE_LANG;try{l||=localStorage.getItem("langue")}catch{}return!/^fr/i.test(l||new URL(location.href).searchParams.get("langue")||navigator.language||"fr")})();if(globalThis.document)document.documentElement.lang=CREA_EN?"en":"fr";`;
export const anglais = {
  name: "anglais",
  setup(b) {
    b.onLoad({ filter: /src[\\/].*\.ts$/ }, async ({ path }) => {
      const { code } = await transform(readFileSync(path, "utf8"), { loader: "ts", target: "esnext" });
      return { contents: traduit(code, path.replace(/.*src[\\/]/, "")), loader: "js", resolveDir: path.replace(/[\\/][^\\/]*$/, "") };
    });
  },
};
export const inutiles = () => Object.keys(dico).filter((k) => !vus.has(k));
