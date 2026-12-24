// Fabrique la version téléphone dans relay/public/app, et la page web des liens dans relay/public/v : `node telephone/fabriquer.mjs [--ecran]`.
// `--ecran` garde le moteur déjà compilé et ne refait que l'interface.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const root = new URL("..", import.meta.url).pathname, out = root + "relay/public/app/", pkg = root + "telephone/pkg/";
const { LANGUE, anglais } = await import(root + "ui/traduire.mjs");
const { build } = createRequire(root + "ui/")("esbuild");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: "inherit" });

if (!process.argv.includes("--ecran") || !existsSync(pkg)) {
  run("cargo", ["build", "--release", "-p", "creanote-telephone", "--target", "wasm32-unknown-unknown"]);
  run("wasm-bindgen", ["--target", "web", "--no-typescript", "--out-dir", pkg, "target/wasm32-unknown-unknown/release/creanote_telephone.wasm"]);
}
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
cpSync(root + "telephone/page", out, { recursive: true });
cpSync(pkg + "creanote_telephone_bg.wasm", out + "moteur.wasm");
const opt = { plugins: [anglais], banner: { js: LANGUE }, bundle: true, minify: true, outdir: out, target: ["safari16.4", "chrome120"], logLevel: "warning", define: { TEL: "true", PAGE: "false" }, alias: { "@tel": root + "ui/src/tel/ecran.ts", "@pont": root + "ui/src/tel/pont.ts" }, absWorkingDir: root + "ui" };
await build({ ...opt, entryPoints: { main: root + "ui/src/main.ts", style: root + "ui/src/style.css" } });
await build({ ...opt, format: "iife", entryPoints: { worker: root + "ui/src/tel/worker.ts" }, define: { ...opt.define, "import.meta.url": "location.href" } });
// Le nom de version vient du contenu : la page se remplace seulement si quelque chose a changé.
const files = readdirSync(out).filter((f) => f !== "sw.js").sort(), hash = createHash("sha256");
for (const f of files) hash.update(f).update(readFileSync(out + f));
const version = hash.digest("hex").slice(0, 12);
await build({ ...opt, format: "iife", entryPoints: { sw: root + "ui/src/tel/sw.ts" }, define: { ...opt.define, VERSION: JSON.stringify(version), FILES: JSON.stringify(["./", ...files.filter((f) => f !== "index.html")]) } });
writeFileSync(root + "telephone/pkg/version", version);
// La page web d'un lien : le même moteur, un écran bien plus petit, et rien d'enregistré chez le visiteur.
const vue = root + "relay/public/v/", define = { ...opt.define, PAGE: "true" };
rmSync(vue, { recursive: true, force: true }); cpSync(root + "telephone/vue", vue, { recursive: true });
await build({ ...opt, outdir: vue, define, alias: { "@tel": root + "ui/src/tel/rien.ts", "@pont": root + "ui/src/page/pont.ts" }, inject: [root + "ui/src/page/memoire.ts"], entryPoints: { main: root + "ui/src/page/main.ts", style: root + "ui/src/style.css" } });
await build({ ...opt, outdir: vue, format: "iife", entryPoints: { worker: root + "ui/src/tel/worker.ts" }, define: { ...define, "import.meta.url": "location.href" } });
for (const f of readdirSync(out)) if (statSync(out + f).size > 24e6) throw new Error(`${f} dépasse les 25 Mo acceptés par Cloudflare.`);
console.log(`Version téléphone ${version} : ${files.map((f) => `${f} ${(statSync(out + f).size / 1e6).toFixed(2)} Mo`).join(", ")}`);
