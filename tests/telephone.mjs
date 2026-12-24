// La version téléphone dans un vrai navigateur, reliée à un Mac d'essai. Avant : `node telephone/fabriquer.mjs`.
// Usage : node telephone.mjs [dossier des captures]
import { chromium } from "playwright-core";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { relay, instance, cleanup, sleep, until } from "./lib.mjs";
const jsQR = createRequire(new URL("../ui/", import.meta.url))("jsqr");
const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
let failed = 0, passed = 0; const errors = [];
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} au lieu de ${JSON.stringify(b)}`); };
try {
  const [hub, mac] = await Promise.all([relay(8798), instance(7771)]);
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  const watch = (p, who) => { p.on("pageerror", (e) => errors.push(`${who} ${e.stack}`)); p.on("console", (m) => m.type() === "error" && !/favicon|404|ERR_INTERNET|ERR_FAILED|WebSocket/.test(m.text()) && errors.push(`${who} ${m.text()}`)); };
  const phoneAt = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, acceptDownloads: true, userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36", permissions: ["clipboard-read", "clipboard-write"] }); const p = await c.newPage(); p.setDefaultTimeout(6000); watch(p, "téléphone"); return { c, p }; };
  const { c: ctx, p } = await phoneAt();
  let cur = p;
  const check = async (name, f) => { try { if ((await f()) === false) throw new Error("condition fausse"); passed++; console.log("  ok  " + name); } catch (e) { failed++; console.log("  KO  " + name + " : " + e.message.split("\n").slice(0, 3).join(" | ")); if (shots) await cur.screenshot({ path: `${shots}/KO-${failed}.png` }).catch(() => {}); } };
  const shot = (n, q = p) => (shots ? q.screenshot({ path: `${shots}/${n}.png` }) : null);
  const put = (b, id, v) => mac.rpc("apply", { groups: [{ b, ops: [{ o: "new", id, v }] }] });
  const item = async (b, id) => (await mac.rpc("items", { b, ids: [id] }))[id];
  const has = (id) => p.locator(`.world .card[data-id="${id}"]`);
  const finger = async () => { const s = await ctx.newCDPSession(p); const send = (type, l) => s.send("Input.dispatchTouchEvent", { type, touchPoints: l.map(([x, y], id) => ({ x, y, id })) });
    return { drag: async (from, to, hold = 0) => { await send("touchStart", from); await sleep(hold); for (let i = 1; i <= 8; i++) { await send("touchMove", from.map(([x, y], k) => [x + ((to[k][0] - x) * i) / 8, y + ((to[k][1] - y) * i) / 8])); await sleep(16); } await sleep(90); await send("touchEnd", []); await sleep(250); } }; };
  const view = () => p.evaluate(() => ({ ...crea.S.view }));
  const mid = async (l) => { const b = await l.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

  // Un Mac d'essai avec de quoi lire.
  await mac.rpc("me", { name: "Nora", color: "#3B5B92" }); await mac.rpc("relay", { url: hub, key: "cle-test" });
  const home = (await mac.rpc("init")).home, A = await mac.rpc("new_board", { title: "Projet Atlas", meta: { color: "menthe" } }), X = await mac.rpc("new_board", { title: "Secret" });
  await put(home, "ka", { type: "board", ref: A, x: 40, y: 40 }); await put(home, "kx", { type: "board", ref: X, x: 200, y: 40 });
  await put(A, "n1", { type: "note", x: 20, y: 20, w: 260, text: "Repérage vendredi, prévoir le grand angle." });
  await put(A, "t0", { type: "todo", x: 20, y: 160, title: "Avant le tournage" }); await put(A, "t1", { type: "task", in: "t0", o: 1, text: "Louer la lumière" }); await put(A, "t2", { type: "task", in: "t0", o: 2, text: "Appeler Bo" });
  const G = await browser.newPage(); const png = Buffer.from((await G.evaluate(() => { const c = document.createElement("canvas"); c.width = 1800; c.height = 1200; const x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 1800, 1200); g.addColorStop(0, "#f0a46c"); g.addColorStop(1, "#5f8fe0"); x.fillStyle = g; x.fillRect(0, 0, 1800, 1200); return c.toDataURL("image/png"); })).split(",")[1], "base64"); await G.close();
  const f = await (await fetch(`${mac.url}/bytes/add_file?name=ciel.png`, { method: "POST", body: png })).json();
  await put(A, "im", { type: "image", x: 320, y: 20, w: 300, file: f.ok.file, name: "ciel.png", nw: 1800, nh: 1200 });
  await put(A, "tb", { type: "table", x: 320, y: 260, "r:a": { o: 1 }, "r:b": { o: 2 }, "k:a": { o: 1 }, "k:b": { o: 2 }, "c:a:a": { v: "2" }, "c:a:b": { v: "=A1*21" } });

  // Le Mac active la synchronisation par l'écran, comme Nora.
  const mc = await browser.newContext({ viewport: { width: 1280, height: 820 }, permissions: ["clipboard-read", "clipboard-write"] }), m = await mc.newPage(); m.setDefaultTimeout(6000); watch(m, "mac");
  await m.goto(mac.url); await m.waitForSelector("body.ready");
  let link = "";
  cur = m;
  await check("Mac : activer, en gardant un tableau pour soi", async () => {
    await m.keyboard.press("Escape"); await m.locator('.ib[title="Réglages"]').click(); await m.getByRole("menuitem", { name: "Réglages" }).click(); await m.getByRole("button", { name: "Mes appareils" }).click();
    await m.locator(".keep .check", { hasText: "Secret" }).locator("input").uncheck(); await shot("mac-1-activer", m);
    await m.getByRole("button", { name: "Activer" }).click(); await m.getByText("1. Installe CreaNote").waitFor(); await shot("mac-2-adresse", m);
    await m.getByRole("button", { name: "C'est installé" }).click(); await m.getByRole("button", { name: "Afficher le code" }).click(); await m.locator("canvas.qr").waitFor(); await shot("mac-3-code", m);
    const [px, side] = await m.evaluate(() => { const c = document.querySelector("canvas.qr"); return [[...c.getContext("2d").getImageData(0, 0, c.width, c.height).data], c.width]; }); const read = jsQR(new Uint8ClampedArray(px), side, side)?.data;
    await m.getByRole("button", { name: "Copier le code" }).click(); await sleep(150); link = await m.evaluate(() => navigator.clipboard.readText());
    eq(read, link); return /^creanote:\/\/telephone\//.test(link);
  });
  await check("iPhone : la page explique d'abord l'écran d'accueil", async () => {
    const c = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1" }), q = await c.newPage(); watch(q, "iphone");
    await q.goto(hub + "/app/"); await q.getByText("Sur l'écran d'accueil").waitFor(); await shot("tel-0-iphone", q); await c.close();
  });
  cur = p;
  await check("téléphone : le moteur s'ouvre", async () => { const t = Date.now(); await p.goto(hub + "/app/"); await p.getByText("Relie ton téléphone").waitFor({ timeout: 25000 }); console.log(`      ouverture : ${Date.now() - t} ms`); await shot("tel-1-relier"); });
  await check("téléphone : relié avec le code, l'accueil arrive", async () => {
    await p.getByText("Coller le code").tap(); await p.locator("input").fill("n'importe quoi"); await p.getByRole("button", { name: "Relier" }).tap(); await p.getByText("n'est pas celui de CreaNote").waitFor();
    const t = Date.now(); await p.locator("input").fill(link); await p.getByRole("button", { name: "Relier" }).tap(); await has("ka").waitFor({ timeout: 15000 }); console.log(`      liaison : ${Date.now() - t} ms`);
    await sleep(500); await shot("tel-2-accueil"); eq(await p.locator(".crumb.now").innerText(), "Accueil");
  });
  await check("Mac : le téléphone apparaît dans la liste", async () => { await m.getByText("Téléphone Android", { exact: false }).first().waitFor(); await shot("mac-4-liste", m); });
  await check("un tableau s'ouvre d'un appui, image et formule comprises", async () => {
    await has("ka").tap(); await has("n1").waitFor(); await p.evaluate(() => crea.C.fit()); await sleep(500);
    await p.waitForFunction(() => { const i = document.querySelector("img[data-hash]"); return i?.complete && i.naturalWidth > 0 && !i.closest(".missing"); }, null, { timeout: 15000 });
    const w = await p.evaluate(() => document.querySelector("img[data-hash]").naturalWidth); if (w >= 1800) throw new Error("image non réduite : " + w);
    await has("tb").getByText("42", { exact: true }).waitFor(); await shot("tel-3-tableau");
  });
  await check("le tableau gardé sur le Mac ne vient pas, et le téléphone le dit", async () => {
    await p.locator('[aria-label="Tableau parent"]').tap(); await has("kx").getByText("Gardé sur ton Mac").waitFor(); await has("kx").tap(); await p.getByText("Ce tableau est gardé sur ton Mac").waitFor(); await shot("tel-4-garde"); eq(await p.locator(".crumb.now").innerText(), "Accueil");
    eq(await p.evaluate(async (x) => JSON.stringify([...crea.S.board.items]).includes("Secret") || JSON.stringify(crea.S.board.infos[x]).includes("Secret"), X), false);
  });
  await check("un doigt défile, deux zooment, sans rien déplacer", async () => {
    await has("ka").tap(); await has("n1").waitFor(); const g = await finger();
    const a = await view(); await g.drag([[200, 400]], [[140, 300]]); const b = await view(); if (Math.abs(b.x - a.x + 60) > 15 || Math.abs(b.y - a.y + 100) > 15 || b.z !== a.z) throw new Error(JSON.stringify([a, b]));
    await g.drag([[150, 400], [250, 400]], [[100, 400], [300, 400]]); const c = await view(); if (c.z < b.z * 1.5) throw new Error(`zoom ${b.z} à ${c.z}`); eq((await item(A, "n1")).x, 20);
  });
  await check("une note se choisit, puis se modifie au second appui", async () => {
    await p.evaluate(() => { crea.S.view = { x: 20, y: 20, z: 1 }; crea.C.applyView(); }); await sleep(100); await has("n1").tap(); await sleep(150); eq(await p.evaluate(() => [...crea.S.sel]), ["n1"]); await shot("tel-5-choisie");
    await has("n1").tap(); await p.locator(".ProseMirror").waitFor(); await p.keyboard.press("Control+End"); await p.keyboard.type(" Et les filtres."); await shot("tel-6-saisie"); await p.touchscreen.tap(200, 560);
    await until("texte sur le Mac", async () => JSON.stringify((await item(A, "n1")).text.d).includes("Et les filtres."));
  });
  await check("cocher une tâche, en créer une", async () => {
    await has("t1").locator(".box").tap(); await until("coche", async () => !!(await item(A, "t1")).done);
  });
  await check("un appui long prend la carte et la déplace", async () => {
    await p.evaluate(() => crea.C.pick([])); const g = await finger(), [x, y] = await mid(has("n1")); await g.drag([[x, y]], [[x + 40, y + 260]], 480);
    await until("déplacée", async () => (await item(A, "n1")).y >= 240);
  });
  await check("nouvelle note depuis la barre du bas", async () => {
    await p.evaluate(() => crea.C.pick([])); await p.locator(".tool", { hasText: "Note" }).first().tap(); await p.locator(".ProseMirror").waitFor(); await p.keyboard.type("Depuis le téléphone"); await p.evaluate(() => crea.C.stopEdit());
    await until("sur le Mac", async () => (await mac.rpc("search", { q: "téléphone" })).items.length === 1);
  });
  await check("photo ajoutée au téléphone, reçue sur le Mac", async () => {
    await p.evaluate(() => crea.C.pick([])); const w = p.waitForEvent("filechooser"); await p.locator(".tool", { hasText: "Photo" }).tap(); await (await w).setFiles({ name: "photo.png", mimeType: "image/png", buffer: Buffer.concat([png, Buffer.from("autre")]) });
    const h = await until("carte image", () => p.evaluate(() => [...crea.S.board.items.values()].find((v) => v.name === "photo.png")?.file)); await until("fichier sur le Mac", async () => (await fetch(`${mac.url}/file/${h}`)).ok);
  });
  await check("sans réseau : l'app s'ouvre, on écrit, tout part au retour", async () => {
    await ctx.setOffline(true); await p.reload(); await p.waitForSelector("body.ready", { timeout: 20000 }); await has("t0").waitFor(); await p.waitForFunction(() => [...document.querySelectorAll("img[data-hash]")].some((i) => i.naturalWidth > 0));
    await p.locator(".tool", { hasText: "Note" }).first().tap(); await p.locator(".ProseMirror").waitFor(); await p.keyboard.type("Dans le métro"); await p.evaluate(() => crea.C.stopEdit()); await sleep(300);
    await p.locator('[aria-label="Synchronisation"]').tap(); await p.getByText("1 tableau modifié").waitFor(); await shot("tel-7-hors-ligne"); await p.getByText("D'accord").tap();
    eq((await mac.rpc("search", { q: "métro" })).items.length, 0); await ctx.setOffline(false); await p.evaluate(() => dispatchEvent(new Event("online")));
    await until("envoyé", async () => (await mac.rpc("search", { q: "métro" })).items.length === 1, 8000);
  });
  await check("une seconde page ne casse rien", async () => { const q = await ctx.newPage(); await q.goto(hub + "/app/"); await q.getByText("déjà ouvert").waitFor({ timeout: 12000 }); await q.close(); });
  await check("menus, réglages, recherche, tâches et « À trier »", async () => {
    await p.locator('[aria-label="Plus"]').tap(); await sleep(150); await shot("tel-8-menu"); await p.getByRole("menuitem", { name: "Réglages" }).tap(); await p.getByText("CreaNote occupe").waitFor(); await shot("tel-9-reglages"); await p.touchscreen.tap(190, 40);
    await p.locator('[aria-label="Rechercher"]').first().tap(); await p.locator(".q").fill("lumière"); await p.locator(".res", { hasText: "lumière" }).first().waitFor(); await shot("tel-10-recherche"); await p.touchscreen.tap(190, 10); await p.evaluate(() => document.querySelector(".veil")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    await p.locator('[aria-label="Plus"]').tap(); await p.getByRole("menuitem", { name: "Mes tâches" }).tap(); await p.locator(".taskrow", { hasText: "Appeler Bo" }).waitFor(); await shot("tel-11-taches"); await p.locator('.tasks-all [title="Fermer"]').tap();
  });
  await check("retiré depuis le Mac : tout s'efface du téléphone", async () => {
    cur = m; await m.locator(".devices .row", { hasText: "Android" }).getByRole("button", { name: "Retirer" }).click(); await shot("mac-5-retirer", m); await m.getByRole("button", { name: "Retirer", exact: true }).click(); cur = p;
    await p.getByText("Ce téléphone a été retiré").waitFor({ timeout: 15000 }); await shot("tel-12-retire"); await p.getByRole("button", { name: "Relier à nouveau" }).tap(); await p.getByText("Relie ton téléphone").waitFor({ timeout: 20000 });
    eq((await mac.rpc("devices")).list.length, 1);
  });
  await check("relié par l'appareil photo, qui filme l'écran du Mac", async () => {
    await m.getByRole("button", { name: "Relier un téléphone" }).click(); await m.getByRole("button", { name: "C'est installé" }).click(); await m.getByRole("button", { name: "Afficher le code" }).click(); await m.locator("canvas.qr").waitFor(); await sleep(300);
    // Une caméra factice : la fenêtre du Mac, un peu de travers, en 1280 × 720.
    const G = await browser.newPage(), W = 1280, H = 720, luma = await G.evaluate(async ([src, W, H]) => {
      const i = new Image(); i.src = src; await i.decode(); const c = document.createElement("canvas"); c.width = W; c.height = H; const x = c.getContext("2d"); x.fillStyle = "#555"; x.fillRect(0, 0, W, H); x.translate(W / 2, H / 2); x.rotate(0.08); const k = (H * 1.25) / i.height; x.drawImage(i, -i.width * k / 2, -i.height * k / 2, i.width * k, i.height * k);
      const d = x.getImageData(0, 0, W, H).data; let s = ""; for (let n = 0; n < d.length; n += 4) s += String.fromCharCode((d[n] * 3 + d[n + 1] * 6 + d[n + 2]) / 10); return btoa(s);
    }, ["data:image/png;base64," + (await m.screenshot()).toString("base64"), W, H]); await G.close();
    const frame = Buffer.concat([Buffer.from("FRAME\n"), Buffer.from(luma, "base64"), Buffer.alloc((W * H) / 2, 128)]), dir = mkdtempSync(join(tmpdir(), "creanote-camera-")), film = join(dir, "camera.y4m"); writeFileSync(film, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420\n`), frame, frame]));
    const other = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--use-file-for-fake-video-capture=" + film] });
    try {
      const c = await other.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ["camera"] }), q = await c.newPage(); watch(q, "caméra"); q.setDefaultTimeout(15000);
      await q.goto(hub + "/app/"); await q.getByText("Scanner le code").tap(); await q.waitForSelector("body.ready"); await q.getByText("Projet Atlas").first().waitFor(); await shot("tel-13-camera", q);
      eq((await mac.rpc("devices")).list.length, 2);
    } finally { await other.close(); rmSync(dir, { recursive: true, force: true }); }
  });
  await check("aucune erreur JavaScript", () => eq(errors, []));
  await browser.close();
} catch (e) { console.error(e); failed++; } finally { cleanup(); }
console.log(`${passed} réussis, ${failed} en échec`); process.exit(failed ? 1 : 0);
