import { execSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { expectDirection, signIn, signInWithNewMfa } from "./helpers";

/**
 * Spec §17.1 "Arabic RTL visual snapshots of Home, Today, daily attendance, payment".
 * Demo data changes every day (dates, counts), so a pixel-by-pixel comparison would fail daily. Instead each
 * screen is checked for what breaks in Arabic: right-to-left, nothing wider than the phone, the bottom
 * navigation drawn from the right, and no English words left in the main headings. A full-page screenshot
 * of each is attached to the test report for a person to look at.
 */
test.describe.configure({ mode: "serial", timeout: 180_000 });

async function checkArabicScreen(page: Page, name: string) {
  await page.waitForLoadState("networkidle");
  await expectDirection(page, "ar");
  const layout = await page.evaluate(() => {
    const nav = document.querySelector("nav[aria-label] ul");
    const rects = nav ? [...nav.querySelectorAll("li")].map((li) => li.getBoundingClientRect()) : [];
    const sideways = rects.every((r) => Math.abs(r.top - rects[0].top) < 2);
    return {
      fits: document.documentElement.scrollWidth <= window.innerWidth + 1,
      // Phone: the first tab is the right-most one. Desktop: the side menu is on the right.
      navRightToLeft:
        rects.length < 2 ||
        (sideways ? rects.every((r, i) => i === 0 || r.left < rects[i - 1].left) : nav!.getBoundingClientRect().left > window.innerWidth / 2),
      headings: [...document.querySelectorAll("main h1, main h2")].map((h) => h.textContent ?? ""),
    };
  });
  expect(layout.fits, `${name}: wider than the phone`).toBe(true);
  expect(layout.navRightToLeft, `${name}: bottom navigation not right-to-left`).toBe(true);
  for (const h of layout.headings) expect(h, `${name}: heading in English`).not.toMatch(/\b(the|and|of|Today|Home|Payment)\b/);
  await test.info().attach(`${name} (Arabic, ${page.viewportSize()?.width} px)`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
}

test.beforeAll(() => {
  execSync("pnpm -s seed:dev-users --reset", { stdio: "ignore" });
});

test("Home in Arabic (owner)", async ({ page }) => {
  await signInWithNewMfa(page, "owner@yanmu.test", "ar");
  await expect(page).toHaveURL(/\/ar\/home$/);
  await checkArabicScreen(page, "Home");
});

test("Today in Arabic (branch manager)", async ({ page }) => {
  await signIn(page, "branch.manager@yanmu.test", "ar");
  await expect(page).toHaveURL(/\/ar\/today$/);
  await checkArabicScreen(page, "Today");
});

test("Daily attendance in Arabic (teacher)", async ({ page }) => {
  await signIn(page, "teacher@yanmu.test", "ar");
  await expect(page).toHaveURL(/\/ar\/my-class$/);
  await page.getByTestId("nav-roll-call").click();
  await expect(page).toHaveURL(/\/ar\/roll-call/);
  await checkArabicScreen(page, "Daily attendance");
});

test("Payment in Arabic (accountant)", async ({ page }) => {
  await signInWithNewMfa(page, "accountant@yanmu.test", "ar");
  await page.goto("/ar/payment");
  await checkArabicScreen(page, "Payment");
});
