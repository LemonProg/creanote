// Refait les images des README dans les deux langues : docs/images/*.webp et docs/images/en/*.webp.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { relay, instance, cleanup, until, sleep } from "./lib.mjs";
import { claude, PLANS } from "./claude-outils.mjs";
const out = new URL("../docs/images/", import.meta.url).pathname, hub = await relay(8823), browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
try {
  for (const en of [false, true]) {
    const T = (fr, e) => (en ? e : fr), dir = out + (en ? "en/" : ""), A = await instance(en ? 7823 : 7822); mkdirSync(dir, { recursive: true });
    const ctx = async (w, h) => { const p = await (await browser.newContext({ viewport: { width: w, height: h }, locale: T("fr-FR", "en-US"), deviceScaleFactor: 2, permissions: ["clipboard-read", "clipboard-write"] })).newPage(); p.setDefaultTimeout(8000); return p; };
    const G = await ctx(100, 100);
    const webp = async (p, nom, l, h) => { const b = (await p.screenshot()).toString("base64"); const u = await G.evaluate(async ([b, l, h]) => { const i = new Image(); i.src = "data:image/png;base64," + b; await i.decode(); const c = document.createElement("canvas"); c.width = l; c.height = h; const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(i, 0, 0, l, h); return c.toDataURL("image/webp", 0.9); }, [b, l, h]); (await import("node:fs")).writeFileSync(`${dir}${nom}.webp`, Buffer.from(u.split(",")[1], "base64")); };
    const ciel = (l, h, stops, sun) => G.evaluate(([l, h, s, sun]) => { const c = document.createElement("canvas"); c.width = l; c.height = h; const x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 0, h); s.forEach((k, i) => g.addColorStop(i / (s.length - 1), k)); x.fillStyle = g; x.fillRect(0, 0, l, h); x.fillStyle = "#ffeed1"; x.beginPath(); x.arc(...sun, 0, 7); x.fill(); return c.toDataURL("image/png").split(",")[1]; }, [l, h, stops, sun]);
    const add = async (name, b64) => (await (await fetch(`${A.url}/bytes/add_file?name=${name}`, { method: "POST", body: Buffer.from(b64, "base64") })).json()).ok;
    await A.rpc("init", { lang: T("fr", "en") }); await A.rpc("me", { name: "Camille", color: "#0F6B5C" }); await A.rpc("relay", { url: hub, key: "cle-test" });
    const { home, me } = await A.rpc("init"), jour = (d) => new Date().setHours(0, 0, 0, 0) + d * 864e5;
    const pose = (b, o) => A.rpc("apply", { groups: [{ b, ops: Object.entries(o).map(([id, v], z) => ({ o: "new", id, v: { z, ...v } })) }] });
    const sous = async (t, color, icon) => A.rpc("new_board", { title: t, meta: { color, ...(icon ? { icon } : {}) } });
    const marque = await sous(T("Identité de marque", "Brand identity"), "menthe"), amb = await sous(T("Planche d'ambiance", "Moodboard"), "peche"), cal = await sous(T("Calendrier", "Schedule"), "lilas"), atlas = await sous(T("Film Atlas", "Atlas film"), "bleu"), decor = await sous(T("Décors", "Locations"), "lilas");
    await pose(home, { k1: { type: "board", ref: marque, x: 40, y: 40 }, k2: { type: "board", ref: atlas, x: 220, y: 40 } });
    const f = await add("lumiere.png", await ciel(1200, 800, ["#e9b872", "#a63d40"], [820, 300, 130])), a = await add("aube.png", await ciel(1800, 1200, ["#24365c", "#e78f5a", "#30251f"], [1200, 690, 90]));
    await pose(marque, {
      n: { type: "note", x: 0, y: 0, w: 280, text: { d: [[T("Le brief", "The brief"), {}], ["\n", { k: "h1" }], [T("Une marque sobre et chaleureuse, pensée pour durer.", "A calm, warm brand, made to last."), {}], ["\n", {}], [T("Trois mots clés", "Three keywords"), {}], ["\n", { k: "h2" }], ...[T("Artisanal", "Handmade"), T("Lumineux", "Bright"), T("Précis", "Precise")].flatMap((w) => [[w, {}], ["\n", { k: "ul" }]])] } },
      i: { type: "image", x: 340, y: 0, w: 320, file: f.file, name: "lumiere.png", nw: 1200, nh: 800, cap: T("Référence de lumière", "Light reference") },
      l: { type: "line", a: { id: "n" }, b: { id: "i" } },
      c: { type: "column", x: 720, y: 0, title: T("Pistes", "Directions") }, c1: { type: "note", in: "c", o: 1, color: "jaune", text: T("Garder une seule couleur vive", "Keep one bright color only") }, c2: { type: "board", in: "c", o: 2, ref: amb }, c3: { type: "board", in: "c", o: 3, ref: cal },
      t: { type: "todo", x: 0, y: 270, w: 280, title: T("À faire cette semaine", "This week") }, t1: { type: "task", in: "t", o: 1, text: T("Choisir la palette", "Pick the palette"), done: true }, t2: { type: "task", in: "t", o: 2, text: T("Tester trois logos", "Test three logos"), due: jour(1) }, t3: { type: "task", in: "t", o: 3, text: T("Préparer la présentation", "Prepare the presentation") },
      s1: { type: "swatch", x: 340, y: 270, w: 94, h: 94, hex: "#E9B872" }, s2: { type: "swatch", x: 453, y: 270, w: 94, h: 94, hex: "#A63D40" }, s3: { type: "swatch", x: 566, y: 270, w: 94, h: 94, hex: "#0F6B5C" },
      b: { type: "table", x: 340, y: 410, "r:a": { o: 0 }, "r:b": { o: 1 }, "r:c": { o: 2 }, "k:x": { o: 0, w: 120 }, "k:y": { o: 1, w: 120 }, "c:a:x": { v: T("Impression", "Print") }, "c:a:y": { v: "1200" }, "c:b:x": { v: "Photo" }, "c:b:y": { v: "850" }, "c:c:x": { v: "Total" }, "c:c:y": { v: T("=SOMME(B1:B2)", "=SUM(B1:B2)") } },
      o: { type: "comment", x: 720, y: 340, w: 262 }, o1: { type: "msg", in: "o", by: me.id, at: Date.now(), text: T("On part sur cette lumière ?", "Shall we go with this light?") },
    });
    await pose(atlas, {
      n: { type: "note", x: 0, y: 0, w: 260, color: "jaune", text: { d: [[T("Trois jours de tournage, un seul lieu", "Three shooting days, one place"), {}], ["\n", { k: "h2" }], [T("Tout se joue au lever du jour.", "Everything happens at dawn."), {}], ["\n", {}]] } },
      i: { type: "image", x: 320, y: 0, w: 400, file: a.file, name: "aube.png", nw: 1800, nh: 1200, cap: T("Lumière recherchée", "The light we want") }, l: { type: "line", a: { id: "n" }, b: { id: "i" } },
      d: { type: "board", ref: decor, x: 780, y: 0 }, w: { type: "doc", x: 780, y: 170, title: T("Note d'intention", "Statement"), text: T("Un film court, sans dialogue.", "A short film, no dialogue.") },
      t: { type: "todo", x: 0, y: 200, w: 260, title: T("Prochaines étapes", "Next steps") }, t1: { type: "task", in: "t", o: 1, text: T("Valider le devis", "Approve the quote"), done: true }, t2: { type: "task", in: "t", o: 2, text: T("Louer la caméra", "Rent the camera"), due: jour(-3) }, t3: { type: "task", in: "t", o: 3, text: T("Envoyer la facture", "Send the invoice"), due: jour(0) }, t4: { type: "task", in: "t", o: 4, text: T("Appeler le décorateur", "Call the set designer") },
      b: { type: "table", x: 320, y: 330, title: "Budget", "r:a": { o: 1 }, "r:b": { o: 2 }, "k:a": { o: 1, w: 200 }, "k:b": { o: 2, w: 200 }, "c:a:a": { v: T("Jours", "Days") }, "c:a:b": { v: "3" }, "c:b:a": { v: "Total" }, "c:b:b": { v: "=B1*1200" } },
    });
    await pose(decor, { d1: { type: "note", x: 20, y: 20, text: T("La jetée, face au phare", "The pier, facing the lighthouse") }, d2: { type: "note", x: 320, y: 20, text: T("L'atelier", "The workshop") } });
    const p = await ctx(1360, 860), va = async (b) => { await p.evaluate((b) => localStorage.setItem("last", b), b); await p.reload(); await p.waitForSelector("body.ready"); await sleep(700); };
    await p.goto(A.url); await p.waitForSelector("body.ready"); await p.keyboard.press("Escape");
    await p.setViewportSize({ width: 1360, height: 624 }); await va(marque); await webp(p, "tableau", 1920, 880);
    await p.setViewportSize({ width: 1360, height: 860 }); await va(home); await p.keyboard.press("t"); await sleep(500); await webp(p, "taches", 1600, 1012); await p.keyboard.press("Escape");
    // Claude, par son vrai chemin.
    await A.rpc("claude_set", { on: true }); const c = claude(A.dir); await c.ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "essai", version: "1" } });
    const EN = [{ cadrage: "Wide shot", mouvement: "Static", duree: "4 s", description: "At dawn, a lone figure walks towards the mountains.", son: "Light wind, steps on gravel" }, { cadrage: "Close-up", mouvement: "Push in", duree: "3 s", description: "She stops and looks up.", dialogue: "Almost there." }, { cadrage: "Low angle", mouvement: "Tilt up", duree: "5 s", description: "The summit appears, the path winding all the way up." }, { cadrage: "Insert", duree: "2 s", description: "The creased map in her hand. **Let's draw this one together.**" }];
    await p.setViewportSize({ width: 1360, height: 860 }); await c.use("storyboard", { titre: T("Vers le sommet", "To the summit"), plans: PLANS.map((x, i) => (en ? { ...x, son: undefined, dialogue: undefined, ...EN[i] } : x)) }); await p.locator(".world .tile").last().dblclick(); await until("dessins", () => p.evaluate(() => { const l = [...document.querySelectorAll(".picture img")]; return l.length === 3 && l.every((i) => i.complete && i.naturalWidth); })); await sleep(300);
    await webp(p, "storyboard", 1600, 1012); c.stop();
    // Le lien web, vu par quelqu'un qui n'a pas CreaNote.
    await va(atlas); await p.getByRole("button", { name: T("Partager", "Share") }).click(); await p.getByRole("button", { name: T("Créer le lien", "Create the link") }).click(); await p.locator('.wstate[data-ok="true"]').waitFor({ timeout: 15000 });
    await p.getByRole("button", { name: T("Copier", "Copy"), exact: true }).click(); await sleep(200); const lien = await p.evaluate(() => navigator.clipboard.readText());
    const v = await ctx(1200, 750); await v.goto(lien); await v.locator('.card[data-id="i"] img').waitFor({ timeout: 20000 }); await until("page", () => v.evaluate(() => [...document.images].every((i) => i.complete))); await sleep(800); await webp(v, "page-web", 1600, 1000);
    console.log(T("français", "anglais"), "fait");
  }
} catch (e) { console.error(e); process.exitCode = 1; } finally { cleanup(); process.exit(); }
