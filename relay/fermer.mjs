// Efface du serveur un partage signalé. Demande la clé de création, jamais écrite dans le terminal.
// Usage, depuis le dossier relay : CREATE_KEY=… node fermer.mjs "<lien de la page ou de l'invitation>"
import { createInterface } from "node:readline/promises";
import { blake3 } from "@noble/hashes/blake3.js";

const [lien] = process.argv.slice(2), cle = process.env.CREATE_KEY;
if (!lien || !cle) { console.error('Usage : CREATE_KEY=… node fermer.mjs "<lien>"'); process.exit(2); }
// Même format que core/src/crypto.rs : version, rôle, secret (32), clé (32), longueur, tableau, serveur.
const b = Buffer.from(lien.slice(lien.lastIndexOf("#") + 1).split("/").pop().trim(), "base64url");
if (b.length < 68 || b[0] !== 1) { console.error("Ce lien n'est pas un lien CreaNote."); process.exit(2); }
const salle = Buffer.from(blake3(b.subarray(2, 34), { context: Buffer.from("creanote 2026-12 room") })).subarray(0, 18).toString("base64url");
const serveur = b.subarray(67 + b[66]).toString();
const q = createInterface({ input: process.stdin, output: process.stdout });
const oui = await q.question(`Effacer de ${serveur} le partage ${salle} ? Écris oui : `);
q.close();
if (oui.trim() !== "oui") process.exit(1);
const r = await fetch(`${serveur}/r/${salle}/move`, { method: "POST", headers: { authorization: `Bearer ${cle}` }, body: JSON.stringify({ since: Number.MAX_SAFE_INTEGER, boxes: [] }) });
console.log(r.ok ? "Partage effacé du serveur." : r.status === 404 ? "Ce partage n'est pas sur ce serveur." : r.status === 409 ? "Ce partage était déjà fermé." : `Refusé (${r.status}).`);
process.exitCode = r.ok ? 0 : 1;
