/**
 * Signs in to the development console and takes a picture of a page, at a
 * desktop and a phone size. For checking a page by eye.
 *
 *   node scripts/dev-stack/shot.cjs <path> <name> [--email x] [--wait ms] [--click "text"]...
 *
 * Writes docs/screenshots/<name>-desktop.png and <name>-mobile.png and
 * prints what the browser's console complained about.
 */
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const clicks = args.flatMap((a, i) => (a === "--click" ? [args[i + 1]] : []));
const [path = "/", name = "page"] = args.filter((a, i) => !a.startsWith("--") && !(args[i - 1] ?? "").startsWith("--"));
const base = flag("base", "http://127.0.0.1:5180");
const email = flag("email", "console2@example.test");
const password = flag("password", "Integration-test-1!");
const wait = Number(flag("wait", "1500"));
const out = flag("out", "docs/screenshots");

(async () => {
const browser = await chromium.launch();
const problems = [];
for (const [label, viewport, scale] of [["desktop", { width: 1440, height: 900 }, 1], ["mobile", { width: 390, height: 844 }, 2]]) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale });
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error") problems.push(`[${label}] ${m.text().slice(0, 300)}`); });
  page.on("pageerror", (e) => problems.push(`[${label}] page error: ${e.message.slice(0, 300)}`));
  await page.goto(`${base}/login`);
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20_000 });
  await page.goto(`${base}${path}`);
  await page.waitForLoadState("networkidle").catch(() => {});
  for (const text of clicks) {
    await page.getByText(text, { exact: false }).first().click();
    await page.waitForTimeout(400);
  }
  await page.waitForTimeout(wait);
  await page.screenshot({ path: `${out}/${name}-${label}.png`, fullPage: false });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (overflow > 1) problems.push(`[${label}] the page is ${overflow}px wider than the screen`);
  await context.close();
}
await browser.close();
console.log(problems.length ? problems.join("\n") : "no browser errors");
})().catch((e) => { console.error(e); process.exit(1); });
