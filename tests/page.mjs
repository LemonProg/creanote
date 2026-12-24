// Une page montrée par lien : ce que voit un visiteur sans application, ce qu'il ne voit pas, et l'application qui prend le relais.
// Demande la version web (node telephone/fabriquer.mjs) et ui/dist. CAPTURES=<dossier> garde des images.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { relay, instance, until, cleanup, sleep } from "./lib.mjs";
const shots = process.env.CAPTURES; if (shots) mkdirSync(shots, { recursive: true });
let passed = 0, failed = 0; const errors = [];
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} au lieu de ${JSON.stringify(b)}`); };
try {
  const [hub, mac, ami] = await Promise.all([relay(8799), instance(7781), instance(7782)]);
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const watch = (p, who) => { p.setDefaultTimeout(6000); p.on("pageerror", (e) => errors.push(`${who} ${e.stack}`)); p.on("console", (m) => m.type() === "error" && !/favicon|404|401|ERR_INTERNET|ERR_FAILED|ERR_INVALID_URL|WebSocket|creanote:/.test(m.text()) && errors.push(`${who} ${m.text()}`)); };
  let cur;
  const check = async (name, f) => { try { if ((await f()) === false) throw new Error("condition fausse"); passed++; console.log("  ok  " + name); } catch (e) { failed++; console.log("  KO  " + name + " : " + e.message.split("\n").slice(0, 3).join(" | ")); if (shots) await cur.screenshot({ path: `${shots}/KO-${failed}.png` }).catch(() => {}); } };
  const shot = (n, q = cur) => (shots ? q.screenshot({ path: `${shots}/${n}.png` }) : null);
  const put = (b, id, v) => mac.rpc("apply", { groups: [{ b, ops: [{ o: "new", id, v }] }] });
  const set = (b, id, k, v) => mac.rpc("apply", { groups: [{ b, ops: [{ o: "set", id, k, v }] }] });
  const add = async (name, body) => (await (await fetch(`${mac.url}/bytes/add_file?name=${name}`, { method: "POST", body })).json()).ok;

  await mac.rpc("me", { name: "Nora", color: "#3B5B92" }); await mac.rpc("relay", { url: hub, key: "cle-test" }); await ami.rpc("me", { name: "Sam", color: "#a00" });
  const home = (await mac.rpc("init")).home, A = await mac.rpc("new_board", { title: "Film Atlas", meta: { color: "menthe" } }), D = await mac.rpc("new_board", { title: "Décors", meta: { color: "lilas" } }), X = await mac.rpc("new_board", { title: "Autre client" });
  await put(home, "ka", { type: "board", ref: A, x: 40, y: 40 }); await put(home, "kx", { type: "board", ref: X, x: 200, y: 40 }); await put(X, "nx", { type: "note", x: 0, y: 0, text: "AUTRECLIENT" });
  await put(A, "n1", { type: "note", x: 20, y: 20, w: 260, color: "jaune", text: { d: [["Trois jours de tournage, un seul lieu", {}], ["\n", { k: "h2" }], ["Tout se joue au lever du jour. Références sur ", {}], ["notre dossier", { a: "https://example.com/" }], ["\n", {}]] } });
  await put(A, "t0", { type: "todo", x: 20, y: 200, w: 260, title: "Prochaines étapes" }); await put(A, "t1", { type: "task", in: "t0", o: 1, text: "Valider le devis", done: true, who: "u" }); await put(A, "t2", { type: "task", in: "t0", o: 2, text: "Choisir le décor" });
  const G = await browser.newPage(); const png = Buffer.from((await G.evaluate(() => { const c = document.createElement("canvas"); c.width = 1800; c.height = 1200; const x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 0, 1200); g.addColorStop(0, "#24365c"); g.addColorStop(0.6, "#e78f5a"); g.addColorStop(1, "#30251f"); x.fillStyle = g; x.fillRect(0, 0, 1800, 1200); x.fillStyle = "#ffe2b0"; x.beginPath(); x.arc(1200, 690, 90, 0, 7); x.fill(); return c.toDataURL("image/png"); })).split(",")[1], "base64"); await G.close();
  const f = await add("aube.png", png), svg = await add("plan.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200"><rect width="300" height="200" fill="#dfe8f5"/><path d="M30 160L110 60L190 130L270 40" stroke="#3b5b92" stroke-width="8" fill="none"/></svg>');
  const pdf = await add("devis.txt", "Devis du film Atlas"), film = await add("essai.mp4", Buffer.alloc(300000, 7));
  await put(A, "im", { type: "image", x: 320, y: 20, w: 360, file: f.file, name: "aube.png", nw: 1800, nh: 1200, cap: "Lumière recherchée" });
  await put(A, "sv", { type: "image", x: 320, y: 330, w: 240, file: svg.file, name: "plan.svg", mime: "image/svg+xml", nw: 300, nh: 200 });
  await put(A, "kd", { type: "board", ref: D, x: 720, y: 20 }); await put(A, "dc", { type: "doc", x: 720, y: 190, title: "Note d'intention", text: "Un film court, sans dialogue." });
  await put(A, "tb", { type: "table", x: 580, y: 330, title: "Budget", "r:a": { o: 1 }, "r:b": { o: 2 }, "k:a": { o: 1 }, "k:b": { o: 2 }, "c:a:a": { v: "Jours" }, "c:a:b": { v: "3" }, "c:b:a": { v: "Total" }, "c:b:b": { v: "=B1*1200" } });
  await put(A, "fi", { type: "file", x: 320, y: 520, ...pdf, name: "devis.txt" }); await put(A, "vi", { type: "file", x: 20, y: 380, ...film, name: "essai.mp4", mime: "video/mp4" });
  await put(A, "li", { type: "line", a: { id: "n1" }, b: { id: "im" } });
  await put(A, "co", { type: "comment", on: "im" }); await put(A, "ms", { type: "msg", in: "co", by: "u", at: 1, text: "ENTRENOUS" }); await put(A, "tr", { type: "note", in: "unsorted", text: "BROUILLON" }); await put(A, "je", { type: "note", x: 0, y: 0, text: "JETE", del: Date.now() });
  await put(D, "d1", { type: "note", x: 20, y: 20, text: "La jetée, face au phare" }); await put(D, "d2", { type: "note", x: 320, y: 20, text: "L'atelier" });

  // --- Sur le Mac
  const mc = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, permissions: ["clipboard-read", "clipboard-write"] }), m = await mc.newPage(); watch(m, "mac"); cur = m;
  await m.goto(mac.url); await m.waitForSelector("body.ready"); await m.keyboard.press("Escape");
  await m.locator(`.card[data-id="ka"]`).dblclick(); await m.locator('.card[data-id="n1"]').waitFor();
  let link = "";
  await check("Mac : créer le lien, voir l'envoi se finir, copier", async () => {
    await m.getByRole("button", { name: "Partager" }).click(); await m.getByText("Montrer sur le web").waitFor(); await shot("mac-1-avant"); await m.getByRole("button", { name: "Créer le lien" }).click();
    await m.locator('.wstate[data-ok="true"]').waitFor({ timeout: 15000 }); await shot("mac-2-lien");
    await m.getByRole("button", { name: "Copier", exact: true }).click(); await sleep(150); link = await m.evaluate(() => navigator.clipboard.readText());
    return link.startsWith(hub + "/v/#");
  });
  if (!link) throw new Error("pas de lien");

  // --- Chez le client, sans application
  const vc = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36" }), v = await vc.newPage(); watch(v, "visiteur"); cur = v;
  const asked = []; v.on("request", (r) => asked.push(r.url())); let heard = ""; v.on("websocket", (w) => { asked.push(w.url()); w.on("framereceived", (x) => { heard += Buffer.from(x.payload).toString("latin1"); }); });
  const card = (id) => v.locator(`.world .card[data-id="${id}"]`);
  await check("visiteur : la page s'affiche sans rien installer", async () => { const t = Date.now(); await v.goto(link); await card("n1").waitFor({ timeout: 20000 }); console.log(`      ouverture : ${Date.now() - t} ms`); eq(await v.title(), "Film Atlas"); await v.locator("h1", { hasText: "Film Atlas" }).waitFor(); });
  await check("images, dessin, tableur et sous-tableau sont là", async () => { for (const i of ["im", "sv"]) await until(i, () => card(i).locator("img").evaluate((x) => x.complete && x.naturalWidth > 0 && !x.closest(".missing"))); eq(await card("tb").locator("td").allInnerTexts(), ["Jours", "3", "Total", "3600"]); await card("kd").getByText("Décors").waitFor(); await shot("web-1"); });
  await check("ni commentaires, ni « À trier », ni corbeille, ni noms, ni autre tableau", async () => {
    const all = await v.evaluate(async () => JSON.stringify([...crea.S.board.items]) + JSON.stringify(crea.S.board.meta) + document.body.innerText);
    for (const w of ["ENTRENOUS", "BROUILLON", "JETE", "AUTRECLIENT", "Nora", '"who"', '"by"']) if (all.includes(w)) throw new Error(w + " est visible");
    eq((await v.evaluate(() => crea.S.board.path.length)), 1);
  });
  await check("la clé ne part jamais au serveur, qui n'envoie que du chiffré", async () => { const code = link.split("#")[1]; if (asked.some((u) => u.includes(code.slice(10, 40)))) throw new Error("clé dans une adresse"); return heard.length > 1000 && !/Film Atlas|tournage/.test(heard); });
  await check("aucune trace chez le visiteur", async () => eq(await v.evaluate(async () => { const l = []; for await (const k of (await navigator.storage.getDirectory()).keys()) l.push(k); return [localStorage.length, l.length, (await indexedDB.databases()).length, document.cookie]; }), [0, 0, 0, ""]));
  await check("rien ne se modifie", async () => {
    await card("n1").dblclick(); await v.keyboard.type("x"); await card("t0").locator(".box").first().click(); const b = await card("n1").boundingBox(), was = await v.evaluate(() => ({ ...crea.S.view }));
    await v.mouse.move(b.x + 60, b.y + 60); await v.mouse.down(); await v.mouse.move(b.x + 160, b.y + 100, { steps: 5 }); await v.mouse.up(); const now = await v.evaluate(() => ({ ...crea.S.view }));
    eq([Math.round(now.x - was.x), Math.round(now.y - was.y)], [100, 40]); eq(await v.locator(".sel, .ProseMirror").count(), 0);
    const e = (await mac.rpc("items", { b: A, ids: ["n1", "t1"] })); eq([e.n1.x, e.t1.done], [20, true]);
  });
  await check("un clic ouvre une image, un document, un sous-tableau", async () => {
    await v.locator(".pct").click(); await sleep(300);
    await card("im").locator(".picture").click(); await v.locator(".modal.image img").waitFor(); await until("grande image", () => v.locator(".modal.image img").evaluate((x) => x.naturalWidth > 1000)); await shot("web-2-image"); await v.keyboard.press("Escape");
    await card("dc").click(); await v.locator(".modal.doc").getByText("sans dialogue").waitFor(); await shot("web-3-document"); await v.keyboard.press("Escape");
    await card("kd").click(); await card("d1").waitFor(); await v.locator(".crumb.now", { hasText: "Décors" }).waitFor(); await shot("web-4-sous-tableau"); await v.goBack(); await card("n1").waitFor();
  });
  await check("un fichier se télécharge, une vidéo attend un clic", async () => {
    const [d] = await Promise.all([v.waitForEvent("download"), card("fi").getByTitle("Ouvrir").click()]); eq(d.suggestedFilename(), "devis.txt");
    eq(await card("vi").locator("video").count(), 0); await card("vi").getByText("Lire la vidéo").click(); await until("vidéo reçue", () => card("vi").locator("video").evaluate((x) => x.src.startsWith("blob:")));
  });
  await check("les changements du Mac arrivent en direct", async () => { await set(A, "t2", "done", true); await put(A, "n9", { type: "note", x: 20, y: 640, text: "Ajout de dernière minute" }); await card("n9").waitFor({ timeout: 8000 }); await put(A, "nb", { type: "note", in: "unsorted", text: "encore" }); });

  // --- Sur un téléphone
  const pc = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1" }), p = await pc.newPage(); watch(p, "téléphone"); cur = p;
  await check("téléphone : la page s'ouvre, un appui ouvre un sous-tableau", async () => { await p.goto(link); await p.locator('.card[data-id="n1"]').waitFor({ timeout: 20000 }); await sleep(600); await shot("tel-1"); await p.evaluate(() => { const v = crea.S.board.items.get("kd"); crea.S.view = { x: 40 - v.x, y: 60 - v.y, z: 1 }; crea.C.applyView(); }); await p.locator('.card[data-id="kd"]').tap(); await p.locator('.card[data-id="d1"]').waitFor(); await shot("tel-2"); await p.getByRole("button", { name: "Tableau précédent" }).tap(); await p.locator('.card[data-id="kd"]').waitFor(); });

  // --- Avec l'application
  const ac = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] }), a = await ac.newPage(); watch(a, "ami"); cur = a;
  await check("Mac du client : la page ouvre l'application", async () => {
    const q = await ac.newPage(); let deep = ""; const cdp = await ac.newCDPSession(q); await cdp.send("Page.enable"); cdp.on("Page.frameRequestedNavigation", (e) => { if (e.url.startsWith("creanote:")) deep = e.url; });
    await q.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" })); await q.goto(link); await q.locator('.card[data-id="n1"]').waitFor({ timeout: 20000 }); await until("appel de l'application", () => deep); await shot("web-5-mac", q); await q.close();
    eq(deep, "creanote://rejoindre/" + link.split("#")[1]);
    // Safari : par un cadre caché, seul moyen de ne pas afficher d'erreur à qui n'a pas l'application.
    const s = await ac.newPage(); await s.addInitScript(() => { Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }); delete window.chrome; }); await s.goto(link); await until("cadre", () => s.evaluate((d) => [...document.querySelectorAll("iframe")].some((f) => f.getAttribute("src") === d), deep)); eq(new URL(s.url()).pathname, "/v/"); await s.close();
  });
  await check("application : le lien ouvre la page directement, en lecture seule", async () => {
    await a.goto(ami.url); await a.waitForSelector("body.ready"); await a.keyboard.press("Escape"); await a.evaluate((l) => navigator.clipboard.writeText(l), link); await a.locator(".stage").click({ position: { x: 600, y: 500 } }); await a.keyboard.press("Control+v");
    // Serveur d'essai, inconnu de cette application : elle demande d'abord. Le vrai serveur est reconnu.
    await a.getByRole("button", { name: "Rejoindre", exact: true }).click(); await a.locator('.card[data-id="n1"]').waitFor({ timeout: 10000 }); await a.getByText("Lecture seule").first().waitFor(); await shot("app-1");
    eq((await ami.rpc("link_info", { link })).page, true);
    const back = await mac.rpc("join", { link }); eq(back.root, A);
  });
  await check("personne ne se présente dans la page", async () => { const i = await ami.rpc("open", { id: (await ami.rpc("join", { link })).root }); eq(Object.keys(i.members).length, 1); eq(i.role, "reader"); const l = await mac.rpc("search", { q: "tournage" }); eq(l.items.length, 1); });

  // --- Réglages du lien
  cur = v;
  await check("sans les sous-tableaux, leur carte et leur contenu disparaissent", async () => { await m.locator(".web .check input").uncheck(); await card("kd").waitFor({ state: "detached", timeout: 8000 }); cur = m; await shot("mac-3-sans"); await m.locator(".web .check input").check(); await card("kd").waitFor({ timeout: 8000 }); });
  cur = v;
  await check("à la corbeille, la page se vide ; restaurée, elle revient", async () => { await set(home, "ka", "del", Date.now()); await v.getByText("n'est pas disponible").waitFor({ timeout: 10000 }); await shot("web-6-corbeille"); await set(home, "ka", "del", null); await card("n1").waitFor({ timeout: 10000 }); });
  await check("le Mac relancé continue de tenir la page à jour", async () => { mac.stop(); await sleep(400); const again = await instance(7781, mac.dir); await again.rpc("apply", { groups: [{ b: A, ops: [{ o: "new", id: "n10", v: { type: "note", x: 320, y: 640, text: "Après relance" } }] }] }); await card("n10").waitFor({ timeout: 10000 }); });
  await check("couper le lien l'éteint partout, sans toucher au tableau", async () => {
    await sleep(1500); cur = m; await m.getByRole("button", { name: "Couper le lien" }).click(); await shot("mac-4-couper"); await m.getByRole("button", { name: "Couper le lien" }).click(); await m.getByRole("button", { name: "Créer le lien" }).waitFor();
    cur = v; await v.getByText("n'est plus partagée").waitFor({ timeout: 10000 }); await shot("web-7-coupe"); await v.reload(); await v.getByText("n'est plus partagée").waitFor({ timeout: 15000 });
    const o = await (await fetch(`${mac.url}/rpc/open`, { method: "POST", body: JSON.stringify({ id: A }) })).json(); return Object.keys(o.ok.items).length > 12 && o.ok.web === false;
  });
  await check("un lien abîmé s'explique", async () => { await v.goto("about:blank"); await v.goto(hub + "/v/#abc"); await v.getByText("Ce lien est incomplet").waitFor(); });
  if (errors.length) { failed++; console.log("erreurs :\n" + [...new Set(errors)].join("\n")); }
  await browser.close();
  console.log(`\n${passed} réussis, ${failed} échoués`);
} catch (e) { console.error("ÉCHEC", e); failed++; } finally { cleanup(); process.exit(failed ? 1 : 0); }
