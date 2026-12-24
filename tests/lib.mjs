// Lance le relais local et des instances de développement isolées.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = new URL("..", import.meta.url).pathname;
const kids = [], dirs = [];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(what, f, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error("délai dépassé : " + what);
    await sleep(60);
  }
}
export const tmp = () => { const d = mkdtempSync(join(tmpdir(), "creanote-")); dirs.push(d); return d; };
const run = (cmd, args, opt) => { const k = spawn(cmd, args, { stdio: "ignore", detached: true, ...opt }); kids.push(k); return k; };
// Les essais lisent l'application en français ; anglais.mjs demande l'anglais lui-même.
Object.assign(process.env, { LANGUAGE: "fr", LANG: "fr_FR.UTF-8" });
const relais = {};
export const eteindre = (port) => process.kill(-relais[port].pid);
export async function relay(port = 8791, dir = root, vars = {}, etat = tmp()) {
  relais[port] = run("npx", ["wrangler", "dev", "--port", port, "--var", "CREATE_KEY:cle-test", ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`]), "--inspector-port", port + 1000, "--persist-to", etat], { cwd: dir + "relay", env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  const url = `http://127.0.0.1:${port}`;
  await until("relais", () => fetch(url).then((r) => r.ok), 40000);
  return url;
}
export async function instance(port, dir = tmp(), bin = root + "target/debug/creanote-dev", ui = root + "ui/dist", hub = "http://127.0.0.1:9") {
  // Sans serveur choisi, une instance ne doit jamais joindre le vrai.
  const k = run(bin, [dir, port, ui], { env: { ...process.env, CREANOTE_RELAIS: hub } });
  const url = `http://127.0.0.1:${port}`;
  const rpc = async (cmd, a = {}) => {
    const r = await (await fetch(`${url}/rpc/${cmd}`, { method: "POST", body: JSON.stringify(a) })).json();
    if ("err" in r) throw new Error(r.err);
    return r.ok;
  };
  await until("instance", () => rpc("init"));
  return { url, dir, rpc, stop: () => process.kill(-k.pid) };
}
export function cleanup() {
  for (const k of kids) try { process.kill(-k.pid); } catch {}
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}
