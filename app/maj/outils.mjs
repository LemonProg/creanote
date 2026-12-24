// Fabrication et signature d'une archive de mise à jour, communes à la publication et à l'essai.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, dirname, join } from "node:path";

export const racine = fileURLToPath(new URL("../..", import.meta.url));
export const run = (cmd, args, opt = {}) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opt })?.trim();
export const versionDe = (app) => run("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", join(app, "Contents/Info.plist")]);
const tauri = join(racine, "app/node_modules/.bin/tauri");

/** Sans les fichiers « ._ » de macOS, qui casseraient la signature de l'app une fois dépliée. */
export function archiver(app, vers) {
  run("/usr/bin/tar", ["--no-xattrs", "--no-mac-metadata", "-czf", vers, "-C", dirname(app), basename(app)], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
}
/** Rend la signature, liée au numéro de version. La clé passe par l'environnement, jamais par la ligne de commande. */
export function signer(archive, version, cle) {
  execFileSync(tauri, ["signer", "sign", "--app-version", version, archive], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: cle, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" } });
  const s = readFileSync(archive + ".sig", "utf8").trim();
  rmSync(archive + ".sig");
  return s;
}
export function nouvelleCle(dossier) {
  const f = join(dossier, "cle");
  execFileSync(tauri, ["signer", "generate", "--ci", "-p", "", "-w", f], { stdio: "ignore" });
  const r = { privee: readFileSync(f, "utf8").trim(), publique: readFileSync(f + ".pub", "utf8").trim() };
  rmSync(f); rmSync(f + ".pub");
  return r;
}
/** Numéro de la paire de clés, présent dans la clé publique comme dans la signature. */
export const paire = (b64) => Buffer.from(Buffer.from(b64, "base64").toString().split("\n")[1], "base64").subarray(2, 10).toString("hex");
export const manifeste = (version, notes, url, signature) => JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms: { "darwin-aarch64": { url, signature } } }, null, 1);
