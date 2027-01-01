// Render smoke test (regression guard for the 3.0.1 black screen):
// loads dist/index.html over file:// in headless Chromium and asserts
// the office UI actually renders with no page errors. Skips cleanly
// when playwright is not installed (CI does not run this).
import { existsSync } from "node:fs";
let chromium;
try { ({ chromium } = await import("playwright")); }
catch { console.log("SKIP render test: playwright not installed"); process.exit(0); }
const dist = new URL("./dist/index.html", import.meta.url).pathname;
if (!existsSync(dist)) { console.error("FAIL dist/index.html missing; run bun build.mjs"); process.exit(1); }
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 412, height: 915 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto("file://" + dist);
await page.waitForTimeout(6000);
const text = await page.evaluate(() => document.body.innerText);
await browser.close();
const must = ["Agent命运共同体", "雪山庄园", "DeepSeek", "Qwen", "GLM", "团队总览", "任务看板", "API 配置"];
const missing = must.filter((s) => !text.includes(s));
if (errors.length || missing.length) {
  console.error("FAIL render", { errors, missing });
  process.exit(1);
}
console.log("PASS render file:// bodyLen=" + text.length);
