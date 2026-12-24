import { build } from "esbuild";
import { LANGUE, anglais, inutiles } from "./traduire.mjs";
import { cpSync, mkdirSync } from "node:fs";
mkdirSync("dist", { recursive: true });
await build({ entryPoints: ["src/main.ts", "src/style.css"], bundle: true, minify: true, outdir: "dist", target: ["safari16", "chrome120"], logLevel: "warning", plugins: [anglais], banner: { js: LANGUE }, define: { TEL: "false", PAGE: "false" }, alias: { "@tel": "./src/tel/rien.ts", "@pont": "./src/tel/pont.ts" } });
cpSync("index.html", "dist/index.html");
if (process.argv.includes("--inutiles")) console.log(inutiles());
