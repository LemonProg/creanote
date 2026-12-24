// Redessine le fond de l'installeur après une modification de fond.html (Playwright requis).
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright");
const ici = (nom) => fileURLToPath(new URL(nom, import.meta.url));
const nav = await chromium.launch();
for (const [echelle, nom] of [[1, "fond.png"], [2, "fond@2x.png"]]) {
  const page = await nav.newPage({ viewport: { width: 1320, height: 860 }, deviceScaleFactor: echelle });
  await page.goto(new URL("fond.html", import.meta.url).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: ici(nom) });
}
await nav.close();
