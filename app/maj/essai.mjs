// Essai d'une vraie mise à jour sur un Mac, avec une app à part (« CreaNote Essai ») et une clé jetable.
//   node app/maj/essai.mjs fabriquer <dossier>   construit l'app, sa version suivante et l'annonce
//   node app/maj/essai.mjs jouer <dossier>       installe dans Applications, sert l'annonce et vérifie
// Deux mises à jour truquées sont proposées avant la bonne ; l'app doit les refuser.
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { archiver, manifeste, nouvelleCle, racine, run, signer, versionDe } from "./outils.mjs";

const [action, d] = process.argv.slice(2), dossier = resolve(d), PORT = 8123, SUITE = "99.0.0", MENSONGE = "99.0.1";
const avant = join(dossier, "avant/CreaNote Essai.app"), apres = join(dossier, "apres/CreaNote Essai.app"), archive = join(dossier, "suite.tar.gz");

if (action === "fabriquer") {
  mkdirSync(dossier, { recursive: true });
  const { privee, publique } = nouvelleCle(dossier), conf = join(dossier, "essai.conf.json");
  writeFileSync(conf, JSON.stringify({
    productName: "CreaNote Essai", identifier: "app.creanote.essai",
    plugins: { "deep-link": { desktop: { schemes: ["creanote-essai"] } }, updater: { endpoints: [`http://127.0.0.1:${PORT}/maj.json`], pubkey: publique, dangerousInsecureTransportProtocol: true } },
  }));
  // Remplace la main de l'utilisateur : clique sur « Installer et relancer », puis sur « Réessayer ».
  appendFileSync(join(racine, "ui/dist/main.js"), `\nsetInterval(()=>document.querySelector(".modal.update .primary:not([disabled])")?.click(),1000);`);
  run(join(racine, "app/node_modules/.bin/tauri"), ["build", "--config", conf], { cwd: join(racine, "app"), stdio: "inherit" });
  for (const x of [avant, apres]) cpSync(join(racine, "target/release/bundle/macos/CreaNote Essai.app"), x, { recursive: true, verbatimSymlinks: true });
  run("/usr/bin/plutil", ["-replace", "CFBundleShortVersionString", "-string", SUITE, join(apres, "Contents/Info.plist")]);
  run("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", apres]);
  archiver(apres, archive);
  writeFileSync(join(dossier, "signature"), signer(archive, SUITE, privee));
} else if (action === "jouer") {
  const cible = "/Applications/CreaNote Essai.app", donnees = mkdtempSync(join(tmpdir(), "creanote-essai-"));
  const bon = readFileSync(archive), truque = Buffer.from(bon), signature = readFileSync(join(dossier, "signature"), "utf8");
  truque[truque.length >> 1] ^= 1;
  const vivants = () => spawnSync("/usr/bin/pgrep", ["-f", cible], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
  const installee = () => { try { return versionDe(cible); } catch { return null; } };
  const debut = versionDe(avant), etapes = [], vues = [];
  const serveur = createServer((q, r) => {
    vues.push({ url: q.url, methode: q.method, entetes: q.headers });
    if (q.url === "/maj.json") {
      if (etapes.length === 3) return r.writeHead(404).end();
      // Premier essai : la bonne archive, mais annoncée sous un autre numéro que celui qui est signé.
      return r.setHeader("content-type", "application/json").end(manifeste(etapes.length ? SUITE : MENSONGE, "Essai", `http://127.0.0.1:${PORT}/suite.tar.gz`, signature));
    }
    etapes.push(installee());
    r.end(etapes.length === 2 ? truque : bon);
  }).listen(PORT, "127.0.0.1");
  const pause = (ms) => new Promise((f) => setTimeout(f, ms)), resultat = [];
  const verifie = (nom, ok, detail = "") => { resultat.push(ok); console.log(`  ${ok ? "ok" : "KO"}  ${nom}${detail ? " : " + detail : ""}`); };
  try {
    rmSync(cible, { recursive: true, force: true });
    cpSync(avant, cible, { recursive: true, verbatimSymlinks: true });
    if (process.env.QUARANTAINE) run("/usr/bin/xattr", ["-w", "com.apple.quarantine", process.env.QUARANTAINE, cible]);
    run("/usr/bin/open", ["--env", `CREANOTE_DONNEES=${donnees}`, cible]);
    let premier = [];
    for (let i = 0; i < 120 && installee() !== SUITE; i++) { premier = premier.length ? premier : vivants(); await pause(500); }
    verifie("numéro de version falsifié refusé", etapes.length >= 2 && etapes[1] === debut);
    verifie("archive modifiée refusée", etapes.length >= 3 && etapes[2] === debut);
    verifie("bonne mise à jour installée", installee() === SUITE, `${debut} puis ${installee()}`);
    // Relancée : un autre processus, qui a de nouveau interrogé le serveur.
    const n = vues.filter((v) => v.url === "/maj.json").length;
    for (let i = 0; i < 40 && vues.filter((v) => v.url === "/maj.json").length === n; i++) await pause(500);
    await pause(3000);
    const la = vivants();
    verifie("relancée sans blocage", la.length > 0 && !la.some((p) => premier.includes(p)), `processus ${premier} puis ${la}`);
    verifie("signature du système intacte", spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", cible]).status === 0);
    const q = spawnSync("/usr/bin/xattr", ["-p", "com.apple.quarantine", cible], { encoding: "utf8" });
    verifie("pas de mise en quarantaine", q.status !== 0, q.stdout.trim());
    verifie("données en place", existsSync(join(donnees, "creanote.db")));
    verifie("rien d'autre que la demande n'est envoyé", vues.every((v) => v.methode === "GET" && Object.keys(v.entetes).every((k) => ["accept", "user-agent", "host", "accept-encoding"].includes(k))), JSON.stringify(vues[0]?.entetes));
  } finally {
    for (const p of vivants()) try { process.kill(+p); } catch {}
    serveur.close(); await pause(1000);
    rmSync(cible, { recursive: true, force: true }); rmSync(donnees, { recursive: true, force: true });
  }
  process.exit(resultat.length === 8 && resultat.every(Boolean) ? 0 : 1);
}
