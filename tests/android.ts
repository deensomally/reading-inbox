import { checkPublisherPreview } from "./reading/reader.ts";
import { verifyPixel } from "./owner/hybrid.ts";
import { verifyPrivateBeta } from "./upgrade/private-beta.ts";
import {
  verifySummaryUpgrade,
  verifyInboxUpgrade,
} from "./upgrade/summaries.ts";
import { recoverLegacy } from "./upgrade/recovery.ts";
import { verifyPassageUpgrade } from "./upgrade/passages.ts";
import { backupJourney } from "./archive/journey.ts";
import {
  checkReadingControls,
  checkReadingDepths,
} from "./reading/controls.ts";
import { compareFeeds } from "./reading/performance.ts";
import { largeLibrary } from "./search/journey.ts";
import { verifyPortability } from "./opml/journey.ts";
// Runs only against an explicitly supplied Android emulator running Chrome.
import { _android as android, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import {
  subscriptionUpgradePreview,
  upgradePreview,
} from "./upgrade/preview.ts";
import { verifyWorkerUpdate } from "./upgrade/worker.ts";
import { verifyUpgrade } from "./upgrade/journey.ts";
import { verifySubscriptionUpgrade } from "./upgrade/subscriptions.ts";
import { ownerPreview } from "./owner/preview.ts";
import { verifyReviewed } from "./owner/journey.ts";
import { readNotebook, readThroughOutage } from "./originals/journey.ts";
import { publicReview } from "./owner/public-review.ts";
const [device] = await android.devices();
if (!device || !device.serial().startsWith("emulator-"))
  throw new Error(
    "Start an isolated Android emulator before running the device check.",
  );
const adb = (...args: string[]) =>
  execFileSync("adb", ["-s", device.serial(), ...args], {
    encoding: "utf8",
  }).trim();
device.setDefaultTimeout(40000);
try {
  adb("reverse", "tcp:4173", "tcp:4173");
  adb("shell", "am", "set-debug-app", "--persistent", "com.android.chrome");
  const context = await device.launchBrowser({
    pkg: "com.android.chrome",
    hasTouch: true,
  });
  const page = await context.newPage();
  const response = await page.goto("http://localhost:4173/");
  expect(response?.ok()).toBe(true);
  // Navigation finishes before the first IndexedDB seed and search index.
  // Wait for a resolved library, including its failure path, before counting.
  const inbox = page.getByRole("heading", {
    level: 1,
    name: "Inbox",
    exact: true,
  });
  await inbox
    .or(page.getByRole("heading", { name: "Library unavailable" }))
    .waitFor({ timeout: 40000 });
  await expect(inbox).toBeVisible();
  await expect(page.locator(".row-link")).toHaveCount(8);
  console.log(
    "Android",
    adb("shell", "getprop", "ro.build.version.release"),
    await page.evaluate(() => navigator.userAgent),
  );
  await expect(page).toHaveTitle("Inbox · Reading Box");
  await page.getByRole("button", { name: "Appearance" }).tap();
  await expect(page.getByRole("radio", { name: "System" })).toBeChecked();
  const dark = page.getByRole("radio", { name: "Dark" });
  await page.locator("label").filter({ has: dark }).tap();
  await expect(dark).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
  await page.getByRole("button", { name: "Close dialog" }).tap();
  await expect(page.getByRole("dialog", { name: "Appearance" })).toBeHidden();
  await page.reload();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await expect(page.locator("#row-night-train .inbox-essence")).toContainText(
    "night train",
  );
  await page.locator("#row-night-train").tap();
  await expect(
    page.getByRole("region", { name: "Brief", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Essence", exact: true }).tap();
  for (const [stage, paragraphs] of [
    ["Essence", 1],
    ["Brief", 1],
    ["Understanding", 3],
  ] as const) {
    const region = page.getByRole("region", { name: stage, exact: true });
    await expect(region.locator(".summary-text p")).toHaveCount(paragraphs);
    await expect(region).toContainText("AI summary");
    await page.getByRole("button", { name: "More detail" }).tap();
  }
  await expect(page.locator(".original-body")).toContainText(
    "meet the train after dark.",
  );
  await page.locator("details summary").tap();
  await expect(
    page.getByRole("link", { name: "View original comments" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to list" }).tap();
  await expect(page.locator("#row-night-train")).toContainText(
    "Original opened",
  );
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await context.setOffline(true);
  await page.reload();
  await page
    .getByRole("link", {
      name: "Read original of The night train that carries a library",
      exact: true,
    })
    .tap();
  await expect(page.locator(".original-body")).toContainText(
    "meet the train after dark.",
  );
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  console.log("Android reading journey and offline appearance passed");
  await context.setOffline(false);
  const site = await upgradePreview();
  const port = "tcp:" + site.port;
  try {
    adb("reverse", port, port);
    await verifyUpgrade(context, site);
    console.log("Android Phase 1 library upgrade and rollback passed");
  } finally {
    adb("reverse", "--remove", port);
    await site.close();
  }
  const owner = await ownerPreview();
  const forward = (port: number, open: boolean) =>
    open
      ? adb("reverse", "tcp:" + port, "tcp:" + port)
      : adb("reverse", "--remove", "tcp:" + port);
  try {
    forward(owner.port, true);
    const live = await context.newPage();
    try {
      await verifyReviewed(live, owner, false);
    } finally {
      await live.close();
    }
    console.log("Android paired feed reader and full-text copy passed");
    const rich = await context.newPage();
    try {
      await readNotebook(rich, owner, true);
      await readThroughOutage(rich, owner, "manual");
      console.log(
        "Android formatted Original, publisher outage, restart, manual copy, retry and restriction passed",
      );
    } finally {
      await rich.close();
    }
  } finally {
    forward(owner.port, false);
    await owner.close();
  }
  const portable = await ownerPreview();
  const portablePage = await context.newPage();
  try {
    forward(portable.port, true);
    await verifyPortability(portablePage, portable, true);
    await backupJourney(portablePage, portable.url, true);
    console.log(
      "Android library JSON export, restore, bulk archive and persistent Undo passed",
    );
    console.log(
      "Android OPML preview, import, retry and XML round-trip passed",
    );
  } finally {
    await portablePage.close();
    forward(portable.port, false);
    await portable.close();
  }
  const upgraded = await subscriptionUpgradePreview();
  const subscriptionPage = await context.newPage();
  try {
    forward(upgraded.port, true);
    await verifySubscriptionUpgrade(subscriptionPage, upgraded);
    console.log(
      "Android Milestone 3 offline subscription upgrade and publisher check on reconnect passed",
    );
  } finally {
    await subscriptionPage.close();
    forward(upgraded.port, false);
    await upgraded.close();
  }
  const previousWorker = await subscriptionUpgradePreview("milestone5");
  const readingPage = await context.newPage();
  try {
    forward(previousWorker.port, true);
    await verifyWorkerUpdate(readingPage, previousWorker);
    console.log(
      "Android Milestone 5 worker update with an open Original passed",
    );
  } finally {
    await readingPage.close();
    forward(previousWorker.port, false);
    await previousWorker.close();
  }
  const history = await subscriptionUpgradePreview("milestone7");
  const historyPage = await context.newPage();
  try {
    forward(history.port, true);
    await recoverLegacy(historyPage, history);
    console.log(
      "Android Milestone 7 private content recovery and offline Original passed",
    );
  } finally {
    await historyPage.close();
    forward(history.port, false);
    await history.close();
  }
  const controls = await context.newPage();
  try {
    await checkReadingControls(controls, true, forward);
    await checkReadingDepths(controls, true, forward);
    await checkPublisherPreview(controls, true, forward);
    console.log("Android publisher preview and offline handoff passed");
    console.log(
      "Android four reading-depth configurations, cached readings and Original passed",
    );
    console.log(
      "Android paired menu, availability, tap actions, Undo, manual and automatic loading passed",
    );
  } finally {
    await controls.close();
  }
  const comparison = await context.newPage();
  try {
    await compareFeeds(comparison, forward);
  } finally {
    await comparison.close();
  }
  const aiSite = await subscriptionUpgradePreview("milestone7b");
  const aiPage = await context.newPage();
  try {
    forward(aiSite.port, true);
    await verifySummaryUpgrade(aiPage, aiSite);
    console.log(
      "Android Milestone 7B upgrade, live depths and offline summary cache passed",
    );
  } finally {
    await aiPage.close();
    forward(aiSite.port, false);
    await aiSite.close();
  }
  const searchPage = await context.newPage();
  try {
    await largeLibrary(searchPage, "http://localhost:4173", true);
    console.log("Android offline inbox search and navigation passed");
  } finally {
    await searchPage.close();
  }
  const inboxSite = await subscriptionUpgradePreview("milestone8");
  const inboxPage = await context.newPage();
  try {
    forward(inboxSite.port, true);
    await verifyInboxUpgrade(inboxPage, inboxSite);
    console.log(
      "Android Milestone 8 upgrade, inbox Essences, Brief and offline reopening passed",
    );
  } finally {
    await inboxPage.close();
    forward(inboxSite.port, false);
    await inboxSite.close();
  }
  if (process.env.READING_BOX_LIVE_REVIEW === "1")
    await publicReview(context, "android", forward);
  const passagePage = await context.newPage();
  try {
    await verifyPassageUpgrade(passagePage, forward);
    console.log(
      "Android publisher passages, pairing and offline Original passed",
    );
  } finally {
    await passagePage.close();
  }
  const betaPage = await context.newPage();
  try {
    await verifyPrivateBeta(betaPage, forward);
    console.log(
      "Android personal beta activation, background Essence and offline depths passed",
    );
  } finally {
    await betaPage.close();
  }
  const phone = await context.newPage();
  try {
    await verifyPixel(phone, forward);
    console.log(
      "Android Pixel hybrid reader, cached offline summary, Saved, Archive and progress exchange passed",
    );
  } finally {
    await phone.close();
  }
  await context.close();
} finally {
  adb("shell", "am", "clear-debug-app");
  adb("reverse", "--remove", "tcp:4173");
  await device.close();
}
