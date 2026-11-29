/**
 * "Performance on a slow phone" (spec §18, Phase 8): opens the main screens of each role as a cheap
 * Android phone on a weak mobile connection would, and reports how long each takes to show.
 *
 *   pnpm perf                                  against http://localhost:3000 (the demo)
 *   PERF_URL=https://staging.example.eg pnpm perf
 *
 * Slow phone = Chrome's CPU slowed 4×, "Slow 4G" network (150 ms round trip, 1.6 Mbit/s down,
 * 750 kbit/s up), 390 × 844 screen. Each screen is opened twice: the first visit (nothing cached)
 * and a second visit (the app's files are cached, as on a phone used every day).
 * Budget: the main content shows (Largest Contentful Paint) within 4 s on the first visit and 2.5 s
 * on later visits. Needs the demo accounts (DEV_USER_PASSWORD) and a production build.
 */
import { chromium, type BrowserContext, type Page } from "@playwright/test";

const base = (process.env.PERF_URL ?? "http://localhost:3000").replace(/\/$/, "");
const password = process.env.DEV_USER_PASSWORD ?? "Yanmu-dev-2026!";
const FIRST_BUDGET_MS = 4000;
const REPEAT_BUDGET_MS = 2500;

const PLAN: { email: string; paths: string[] }[] = [
  { email: "teacher@yanmu.test", paths: ["/ar/my-class", "/ar/roll-call", "/ar/incident"] },
  { email: "branch.manager@yanmu.test", paths: ["/ar/today", "/ar/children", "/ar/today/roster", "/ar/daily-close", "/ar/more"] },
  { email: "front.desk@yanmu.test", paths: ["/ar/paid"] },
  { email: "accountant@yanmu.test", paths: ["/ar/money", "/ar/invoices", "/ar/payment", "/ar/month-close"] },
  { email: "owner@yanmu.test", paths: ["/ar/home", "/ar/branches", "/ar/inbox", "/ar/home/overdue_tuition"] },
];

interface Result {
  path: string;
  role: string;
  visit: "first" | "repeat";
  lcp: number;
  load: number;
  kb: number;
}

async function slowDown(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  return cdp;
}

async function measure(page: Page, url: string): Promise<{ lcp: number; load: number; kb: number }> {
  let bytes = 0;
  const onResponse = (r: { headers(): Record<string, string> }) => {
    bytes += Number(r.headers()["content-length"] ?? 0);
  };
  page.on("response", onResponse);
  await page.goto(url, { waitUntil: "load", timeout: 60_000 });
  const timing = await page.evaluate(
    () =>
      new Promise<{ lcp: number; load: number }>((resolve) => {
        let lcp = 0;
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) lcp = Math.max(lcp, e.startTime);
        }).observe({ type: "largest-contentful-paint", buffered: true });
        setTimeout(() => {
          const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
          resolve({ lcp: Math.round(lcp), load: Math.round(nav.loadEventEnd) });
        }, 500);
      }),
  );
  page.off("response", onResponse);
  return { ...timing, kb: Math.round(bytes / 1024) };
}

async function signIn(context: BrowserContext, email: string) {
  const r = await context.request.post(`${base}/api/auth/sign-in/email`, {
    data: { email, password },
    headers: { Origin: base },
  });
  if (!r.ok()) throw new Error(`Sign-in failed for ${email}: ${r.status()}`);
}

const browser = await chromium.launch();
const results: Result[] = [];
try {
  for (const { email, paths } of PLAN) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "ar-EG" });
    await signIn(context, email);
    const page = await context.newPage();
    await slowDown(page);
    for (const path of paths) {
      // A fresh cache for the first visit of each screen, so its files are downloaded again.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Network.clearBrowserCache");
      const first = await measure(page, base + path);
      const repeat = await measure(page, base + path);
      const role = email.split("@")[0];
      results.push({ path, role, visit: "first", ...first }, { path, role, visit: "repeat", ...repeat });
    }
    await context.close();
  }
} finally {
  await browser.close();
}

const over = results.filter((r) => r.lcp > (r.visit === "first" ? FIRST_BUDGET_MS : REPEAT_BUDGET_MS));
console.log(`Slow phone (CPU 4×, Slow 4G) against ${base}\n`);
console.log("screen".padEnd(28) + "role".padEnd(18) + "visit".padEnd(8) + "shows (LCP)".padStart(12) + "loaded".padStart(10) + "download".padStart(11));
for (const r of results) {
  const mark = over.includes(r) ? "  over budget" : "";
  console.log(r.path.padEnd(28) + r.role.padEnd(18) + r.visit.padEnd(8) + `${(r.lcp / 1000).toFixed(1)} s`.padStart(12) + `${(r.load / 1000).toFixed(1)} s`.padStart(10) + `${r.kb} KB`.padStart(11) + mark);
}
console.log(`\nBudget: shows within ${FIRST_BUDGET_MS / 1000} s on a first visit, ${REPEAT_BUDGET_MS / 1000} s afterwards. ${over.length === 0 ? "All screens within budget." : `${over.length} over budget.`}`);
process.exit(over.length === 0 ? 0 : 1);
