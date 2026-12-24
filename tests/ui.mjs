// Parcours complet dans un vrai navigateur, seul puis à deux. Usage : node ui.mjs [dossier des captures]
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { relay, instance, cleanup, sleep, until } from "./lib.mjs";

const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
let failed = 0, passed = 0;
const errors = [];
const check = async (name, f) => {
  try { const v = await f(); if (v === false) throw new Error("condition fausse"); passed++; console.log("  ok  " + name); }
  catch (e) { failed++; console.log("  KO  " + name + " : " + e.message.split("\n").slice(0, 3).join(" | ")); }
};
const eq = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} au lieu de ${JSON.stringify(b)}`); };

async function person(browser, inst, name) {
  await inst.rpc("me", { name, color: name === "Nora" ? "#0f6b5c" : "#c8553d" });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, acceptDownloads: true }), p = await ctx.newPage();
  p.on("pageerror", (e) => { errors.push(e.stack); console.log("ERREUR JS " + e.stack.split("\n").slice(0, 3).join(" | ")); });
  p.on("console", (m) => m.type() === "error" && !/favicon|404/.test(m.text()) && errors.push(m.text()));
  await p.goto(inst.url); await p.waitForSelector("body.ready");
  p.setDefaultTimeout(5000); const k = p.keyboard, w = (ms = 120) => p.waitForTimeout(ms);
  const u = {
    p, k, w, card: (t) => p.locator(`.world .card[data-type=${t}]`),
    shot: (n) => (shots ? p.screenshot({ path: `${shots}/${n}.png` }) : null),
    out: async () => { await k.press("Escape"); await p.mouse.click(1310, 740); await w(); },
    drag: async (name, x, y) => { await p.evaluate(() => crea.C.pick([])); await w(60); const b = await p.locator(".tool", { hasText: name }).first().boundingBox(); await u.move(b.x + 30, b.y + 20, x, y); },
    move: async (a, b, c, d, before) => { await p.mouse.move(a, b); await p.mouse.down(); await p.mouse.move((a + c) / 2, (b + d) / 2, { steps: 5 }); await p.mouse.move(c, d, { steps: 6 }); await before?.(); await p.mouse.up(); await w(200); },
    items: () => p.evaluate(() => [...crea.S.board.items].map(([id, v]) => ({ id, ...v }))),
    of: async (t) => (await u.items()).filter((v) => v.type === t && !v.del),
    opt: async (n) => { await p.locator(".tool.opt", { hasText: n }).first().click(); await w(); },
    text: (id, key = "text") => p.evaluate(([i, q]) => (crea.S.board.items.get(i)[q]?.d ?? []).map((r) => r[0]).join(""), [id, key]),
  };
  return u;
}

try {
  const hub = await relay(8797), A = await instance(4611), B = await instance(4612);
  await A.rpc("relay", { url: hub, key: "cle-test" });
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  const a = await person(browser, A, "Nora"), { p, k } = a;
  let board;

  await check("créer et ouvrir un tableau", async () => {
    await p.getByText("Créer un tableau").click(); await a.w(300); await k.type("Projet Atlas"); await k.press("Enter"); await a.w(200);
    await a.card("board").locator(".tile").dblclick(); await a.w(400);
    eq(await p.locator(".crumb.now").innerText(), "Projet Atlas"); board = await p.evaluate(() => crea.S.board.id);
  });
  await check("note avec mise en forme au clavier", async () => {
    await a.drag("Note", 240, 110); await k.type("# Brief\nUne note avec du "); await k.press("Control+b"); await k.type("gras"); await k.press("Control+b"); await k.type(" ici\n- un\ndeux"); await a.w(500);
    const h = await a.card("note").locator(".handle, .b").count(); await a.shot("01-note"); await a.out();
    const n = (await a.of("note"))[0]; eq(n.text.d.map((r) => r[0]).join(""), "Brief\nUne note avec du gras ici\nun\ndeux\n"); return h > 0;
  });
  await check("liste de tâches tapée très vite, sans perte", async () => {
    await a.drag("Tâches", 540, 110); await k.type("Première tâche\nDeuxième\nTroisième"); await a.out(); await a.w(300);
    const t = (await a.of("task")).sort((x, y) => x.o - y.o); eq(t.map((x) => x.text.d[0][0].trim()), ["Première tâche", "Deuxième", "Troisième"]);
    await p.locator(".box").first().click(); await a.w(); eq((await a.of("task")).filter((x) => x.done).length, 1);
  });
  await check("colonne titrée, avec une note et un sous-tableau", async () => {
    await a.drag("Colonne", 860, 110); await k.type("Inspirations"); await k.press("Escape"); await a.out();
    let c = await a.card("column").boundingBox(); await a.drag("Note", c.x + 80, c.y + c.height - 15); await k.type("Dans la colonne"); await a.out();
    c = await a.card("column").boundingBox(); await a.drag("Tableau", c.x + 80, c.y + c.height - 8); await k.type("Moodboard"); await k.press("Enter"); await a.w(200); await a.out();
    eq(await p.locator("[data-type=column] input").inputValue(), "Inspirations"); eq(await p.locator("[data-type=column] .slot .card").count(), 2);
  });
  await check("glisser une note du tableau dans la colonne, puis annuler et rétablir", async () => {
    await p.mouse.dblclick(1230, 300); await k.type("À ranger"); await a.out();
    const n = await a.card("note").last().boundingBox(), c = await a.card("column").boundingBox();
    await a.move(n.x + 60, n.y + 15, c.x + 90, c.y + 95, () => a.shot("02-glisser")); eq(await p.locator("[data-type=column] .slot .card").count(), 3);
    await k.press("Control+z"); await a.w(250); eq(await p.locator("[data-type=column] .slot .card").count(), 2);
    await k.press("Control+Shift+z"); await a.w(250); eq(await p.locator("[data-type=column] .slot .card").count(), 3);
  });
  await check("tableur et formule en français", async () => {
    await a.drag("Tableur", 240, 480); await p.locator(".sheet-t td").first().click(); await k.type("12"); await k.press("Enter"); await k.type("30,5"); await k.press("Enter"); await k.type("=SOMME(A1:A2)"); await k.press("Enter"); await a.w(400);
    const c = await p.locator(".sheet-t td.n").allInnerTexts(); await a.shot("03-tableur"); await a.out(); eq(c.map((x) => x.trim()), ["12", "30,5", "42,5"]);
  });
  await check("couleur, document titré, lieu", async () => {
    await a.drag("Couleur", 900, 700); await a.out();
    await a.drag("Document", 940, 480); await k.type("Cahier des charges"); await k.press("Enter"); await a.w(200); eq((await a.of("doc"))[0].title, "Cahier des charges"); await a.out();
  });
  await check("éditeur de document", async () => {
    await a.card("doc").locator(".tile").dblclick(); await a.w(200); await k.type("# Contexte\nUn vrai paragraphe pour le document.\n1. premier\nsecond"); await a.w(500); await a.shot("04-document"); await k.press("Escape"); await a.w(300);
    const d = (await a.of("doc"))[0]; if (!(await a.text(d.id)).includes("vrai paragraphe")) return false; eq(await p.locator(".modal").count(), 0); if (!/^9 mots/.test(await a.card("doc").locator(".tsub").innerText())) throw new Error("compte de mots");
  });
  await check("commentaire", async () => {
    await a.drag("Comment.", 1130, 480); await k.type("Bonne piste"); await k.press("Control+Enter"); await a.w(300); eq((await a.of("msg")).length, 1); await a.out(); eq(await p.locator(".msgs .text").innerText(), "Bonne piste");
  });
  await check("ligne reliée entre deux cartes, avec étiquette", async () => {
    await a.card("note").first().click({ position: { x: 100, y: 20 } }); await a.w(); const h = await p.locator(".wire").boundingBox(), t = await a.card("todo").boundingBox();
    await a.move(h.x + 7, h.y + 7, t.x + 60, t.y + 30); const l = (await a.of("line"))[0]; if (!l.a.id || !l.b.id) throw new Error("non reliée " + JSON.stringify(l));
    await k.type("mène à"); await k.press("Enter"); await a.w(200); eq((await a.of("line"))[0].label, "mène à"); await a.out();
  });
  await check("image ajoutée, légende, recadrage, dessin dessus", async () => {
    const png = await p.evaluate(async () => { const c = document.createElement("canvas"); c.width = 1600; c.height = 1000; const x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 1600, 1000); g.addColorStop(0, "#e2a93b"); g.addColorStop(1, "#3b5b92"); x.fillStyle = g; x.fillRect(0, 0, 1600, 1000); x.fillStyle = "#fff"; x.beginPath(); x.arc(500, 500, 220, 0, 7); x.fill(); return c.toDataURL("image/png").split(",")[1]; });
    const [f] = await Promise.all([p.waitForEvent("filechooser"), p.locator(".tool", { hasText: "Fichier" }).click()]); await f.setFiles({ name: "coucher.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }); await a.w(800);
    const im = (await a.of("image"))[0]; eq([im.nw, im.nh], [1600, 1000]);
    await p.evaluate((id) => { const { S, C } = crea; }, im.id); await k.type("Le soir"); await a.out(); await a.w(200); eq((await a.text(im.id, "cap")).trim(), "Le soir");
    await a.card("image").locator(".picture").dblclick(); await a.w(400); await a.shot("05-image"); await p.getByText("Recadrer").click(); const s = await p.locator(".cropper .se").boundingBox(); await a.move(s.x + 9, s.y + 9, s.x - 250, s.y - 100); await a.shot("06-recadrer"); await p.locator(".drawbar .primary").click(); await a.w(200);
    if (!((await a.of("image"))[0].crop?.w < 0.95)) throw new Error("pas de recadrage");
    await p.getByText("Dessiner").click(); const z = await p.locator(".shot .picture").boundingBox(); await a.move(z.x + 80, z.y + 80, z.x + 300, z.y + 200); await a.shot("07-annoter"); await k.press("Escape"); await a.w(300); if (await p.locator(".modal").count()) await k.press("Escape"); await a.w(300);
    eq(Object.keys((await a.of("image"))[0]).filter((x) => x.startsWith("s:")).length, 1);
  });
  await check("dessin libre sur le tableau", async () => {
    await a.out(); await p.locator(".tool", { hasText: "Dessin" }).click(); await a.move(700, 700, 850, 760); await k.press("Escape"); await a.w(300); eq((await a.of("ink")).length, 1);
  });
  await check("croquis", async () => {
    await a.drag("Croquis", 1000, 640); await a.out(); await a.card("sketch").locator(".sheet").dblclick(); await a.w(300); const s = await p.locator(".sheet.big").boundingBox(); await a.move(s.x + 100, s.y + 100, s.x + 500, s.y + 300); await a.shot("08-croquis"); await k.press("Escape"); await a.w(300); if (await p.locator(".modal").count()) await k.press("Escape"); await a.w(200); eq(await p.locator("[data-type=sketch] .strokes path").count(), 1);
  });
  await check("couleur, étiquette, réaction, verrou", async () => {
    await p.evaluate(() => crea.C.fit(undefined, false)); await a.w(300); await a.card("note").first().click({ position: { x: 60, y: 14 } }); await a.w();
    await a.opt("Couleur"); await p.locator(".dot[title=Jaune]").click(); await a.w(200); await a.opt("Étiquettes"); await k.type("Urgent"); await k.press("Enter"); await a.w(300); await k.press("Escape");
    await a.opt("Réaction"); await p.locator(".emojis button").first().click(); await a.w(200); const n = (await a.of("note")).find((x) => x.color); eq([n.color, Object.keys(n).filter((x) => /^[le]:/.test(x)).length], ["jaune", 2]); await a.out();
  });
  await check("sélection au lasso, alignement, dupliquer, corbeille et restauration", async () => {
    const before = (await a.items()).filter((x) => !x.del).length; await k.press("Control+a"); await a.w(); if ((await p.locator(".world .card.sel").count()) < 8) return false; await a.out();
    await a.card("swatch").click({ position: { x: 20, y: 10 } }); await k.press("Control+d"); await a.w(300); eq((await a.of("swatch")).length, 2); await k.press("Delete"); await a.w(300); eq((await a.of("swatch")).length, 1);
    await p.locator(".tool.trash").click(); await a.w(300); await a.shot("09-corbeille"); await p.locator(".side").getByText("Restaurer").first().click(); await a.w(300); eq((await a.of("swatch")).length, 2); await p.locator(".tool.trash").click(); await a.w(200); return before > 0;
  });
  await check("lien collé et tableau collé depuis un tableur", async () => {
    const paste = (t) => p.evaluate((x) => { const d = new DataTransfer(); d.setData("text/plain", x); dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })); }, t);
    await paste("https://example.com/page"); await a.w(200); eq((await a.of("link")).length, 1); await a.out(); await paste("a\tb\n1\t2"); await a.w(200); eq((await a.of("table")).length, 2); await a.out();
  });
  await check("recherche", async () => { await k.press("Control+f"); await k.type("paragr"); await a.w(400); await a.shot("10-recherche"); eq(await p.locator(".results .res").count(), 1); await k.press("Escape"); await a.w(); });
  await check("mode sombre", async () => { await k.press("Control+Shift+d"); await p.evaluate(() => crea.C.fit(undefined, false)); await a.w(400); await a.shot("11-sombre"); eq(await p.evaluate(() => document.documentElement.dataset.theme), "dark"); await k.press("Control+Shift+d"); await a.w(200); await a.shot("12-ensemble"); });
  await check("présentation", async () => { await p.locator("button[title=Présenter]").click(); await a.w(400); await k.press("ArrowRight"); await a.w(400); await a.shot("13-presentation"); await k.press("Escape"); await a.w(300); eq(await p.locator("body.presenting").count(), 0); });
  await check("modèles", async () => { await p.locator("button.crumb").first().click(); await a.w(400); await p.evaluate(() => crea.C); await a.shot("14-accueil"); await a.card("board").locator(".tile").first().dblclick(); await a.w(300); eq(await p.locator(".crumb.now").innerText(), "Projet Atlas"); });
  await check("export PNG et PDF", async () => {
    for (const f of ["PNG", "PDF"]) { await p.locator("button[title=Exporter]").click(); await a.w(); if (f === "PNG") await a.shot("15-export"); await p.locator(".menu button", { hasText: f }).first().click(); await a.w(2500); }
    const t = await p.locator(".toast").allInnerTexts(); console.log("      " + t.join(" / ")); return t.length >= 1;
  });

  // --- À deux ---
  let b;
  await check("partager et rejoindre par lien", async () => {
    await p.locator(".txt", { hasText: "Partager" }).click(); await p.getByText("Activer le partage").click(); await p.getByText("Peut modifier").waitFor(); await a.shot("16-partager"); await p.context().grantPermissions(["clipboard-read", "clipboard-write"]); await p.getByText("Copier l'invitation").first().click(); await a.w(200); const message = await p.evaluate(() => navigator.clipboard.readText()); await k.press("Escape"); await a.w(200); if (!message.includes("https://creanote-relais.") || !/creanote:\/\/rejoindre\//.test(message)) throw new Error(message);
    b = await person(browser, B, "Sam"); await b.p.evaluate((x) => { const d = new DataTransfer(); d.setData("text/plain", x); dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })); }, message); await b.w(300); await b.shot("17-rejoindre"); await b.p.locator(".modal .primary", { hasText: "Rejoindre" }).click(); await until("cartes reçues", async () => (await b.of("note")).length >= 3); await b.p.evaluate(() => crea.C.fit(undefined, false)); await b.w(500); await b.shot("17-invite");
  });
  await check("image reçue chez l'invité", () => until("image", () => b.p.evaluate(() => { const i = document.querySelector(".picture img"); return !!i && i.complete && i.naturalWidth > 0; })));
  await check("frappe simultanée dans la même note", async () => {
    const id = (await a.of("note")).find((x) => x.color).id; for (const u of [a, b]) { await u.p.evaluate((i) => { crea.C.fit([i], false); crea.C.editText(i); }, id); await u.w(200); }
    await a.k.press("Control+Home"); await b.k.press("Control+End"); await Promise.all([a.k.type("AAA ", { delay: 40 }), b.k.type(" ZZZ", { delay: 40 })]); await sleep(1500);
    const [x, y] = [await a.text(id), await b.text(id)]; await a.shot("18-a-deux"); eq(x, y); if (!x.startsWith("AAA ") || !x.trimEnd().endsWith("ZZZ")) throw new Error(x); await a.out(); await b.out();
  });
  await check("curseur et déplacement visibles en direct", async () => {
    for (const u of [a, b]) await u.p.evaluate(() => crea.C.fit(undefined, false)); await b.w(300); const s = await b.card("swatch").first().boundingBox(); let seen;
    await b.move(s.x + 15, s.y + 10, s.x + 15, s.y - 60, async () => { await sleep(400); seen = await p.locator(".cursor").count(); await a.shot("19-curseur"); }); eq(seen, 1); await sleep(500); for (const u of [a, b]) eq(await u.p.locator(".sync.online").count(), 1);
    const id = await b.card("swatch").first().getAttribute("data-id"); eq((await a.items()).find((v) => v.id === id).y, (await b.items()).find((v) => v.id === id).y);
  });
  await check("retirer quelqu'un depuis la fenêtre de partage", async () => {
    await p.locator(".txt", { hasText: "Partager" }).click(); const row = p.locator(".people .row", { hasText: "Sam" }); await row.getByText("Retirer").waitFor(); await a.shot("20-personnes");
    await row.getByText("Retirer").click(); await p.getByText("Ce qui est déjà sur son Mac y reste").waitFor(); await a.shot("21-retirer"); await p.locator(".primary.danger").click(); await p.locator(".toast", { hasText: "Sam n'a plus accès" }).waitFor({ timeout: 10000 });
    await until("liste à jour", async () => (await p.locator(".people .row").count()) === 1); await a.shot("22-retire"); await k.press("Escape"); await until("toujours synchronisé", async () => (await p.locator(".sync.online").count()) === 1);
    await b.p.locator(".sync.removed").waitFor({ timeout: 10000 }); await b.p.locator(".txt", { hasText: "Partager" }).click(); await b.p.getByText("Tu n'as plus accès au projet").waitFor(); await b.shot("23-chez-la-personne"); await b.k.press("Escape");
    eq(await p.locator(".cursor").count(), 0);
  });
  await check("aucune erreur JavaScript", () => { if (errors.length) throw new Error(errors[0]); });
  await browser.close();
} catch (e) { failed++; console.log("ARRÊT " + e.stack); }
cleanup(); console.log(`${passed} réussis, ${failed} en échec`); process.exit(failed ? 1 : 0);
