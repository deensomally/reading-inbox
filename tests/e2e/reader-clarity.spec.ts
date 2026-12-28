import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { checkPublisherPreview, readerPreview } from "../reading/reader.ts";
import { setReadingDepths } from "../reading/depths.ts";
import { pairPage } from "../owner/journey.ts";
import { betaEngine } from "../../shared/summary.ts";
import { summaryCacheKey } from "../../service/summaries.ts";

const row = (page: Page, title: string) =>
  page.locator(".row-link").filter({ hasText: title });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const options = (page: Page) =>
  page.getByRole("navigation", { name: "Reading depth" }).getByRole("button");

test("a navigation-only preview opens the publisher text directly and survives an offline reload", async ({
  page,
  hasTouch,
}) => {
  await checkPublisherPreview(page, !!hasTouch);
});

test("missing, incomplete and restricted editions expose only the permitted text and publisher link", async ({
  page,
}) => {
  const site = await readerPreview();
  try {
    const requests: { cachedOnly?: boolean }[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/summary")) requests.push(r.postDataJSON());
    });
    await pairPage(page, site);
    await setReadingDepths(page);
    for (const [title, qualification, text] of [
      ["Before the storm", "Too little context", "one timber pier"],
      ["A walk at low tide", "Too little context", "old path"],
      ["Pier plans", "Publisher only", ""],
      ["The harbour ledger", "Subscriber-only article", ""],
      [
        "Harbour archive",
        "doesn’t permit summaries",
        "harbour archive reopens",
      ],
    ]) {
      await row(page, title).press("Enter");
      await expect(page).toHaveURL(/\/original$/);
      await expect(page.locator(".stage-content")).toContainText(qualification);
      await expect(options(page)).toHaveCount(0);
      await expect(button(page, "More detail")).toHaveCount(0);
      await expect(page.locator(".paper")).not.toContainText(
        /short account|recommended|Summary unavailable/,
      );
      await expect(
        page.getByRole("link", { name: "Open on publisher site" }),
      ).toHaveCount(1);
      if (text)
        await expect(page.locator(".original-body")).toContainText(text);
      else {
        await expect(page.locator(".original-body")).toHaveCount(0);
        await expect(page.getByRole("button", { name: /Copy/ })).toHaveCount(0);
      }
      await button(page, "Back to list").click();
    }
    expect(requests.every((r) => r.cachedOnly)).toBe(true);
  } finally {
    await site.close();
  }
});

test("an older, service-only accepted depth remains available by explicit choice, including offline", async ({
  page,
  context,
}) => {
  const site = await readerPreview();
  try {
    const db = site.catalog();
    const article = db.article(
      "local",
      String(
        db.db
          .prepare(
            "SELECT id FROM articles WHERE json_extract(metadata,'$.title')=?",
          )
          .get("Before the storm")!.id,
      ),
    );
    const key = summaryCacheKey(
      "local",
      article.id,
      article.revision,
      article,
      "brief",
      betaEngine,
    );
    const earlier = {
      revision: article.revision,
      coverage: article.coverage,
      depth: "brief",
      engine: betaEngine,
      paragraphs: ["The writer asks why a timber pier survived the storm."],
      evidence: [[1]],
    };
    db.db
      .prepare("INSERT INTO ai_cache VALUES(?,?,?,?)")
      .run(key, article.id, article.revision, JSON.stringify(earlier));
    const sent: { cachedOnly?: boolean }[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/summary")) sent.push(r.postDataJSON());
    });
    await pairPage(page, site);
    await row(page, "Before the storm").click();
    await expect(page).toHaveURL(/\/original$/);
    await expect(page.locator(".original-body")).toContainText(
      "one timber pier",
    );
    await page.getByText("Previously cached depths").click();
    await button(page, "Read cached Brief").click();
    await expect(page.locator(".summary-text")).toContainText(
      earlier.paragraphs[0],
    );
    await expect(options(page)).toHaveText(["Brief", "Original"]);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator(".summary-text")).toContainText(
      earlier.paragraphs[0],
    );
    await expect(page.locator("#stage-source")).toContainText("Personal beta");
    await page.getByText("Supporting passages", { exact: true }).click();
    await expect(page.locator("details[open]")).toContainText(
      article.paragraphs[0],
    );
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((r) => r.cachedOnly)).toBe(true);
    expect(db.db.prepare("SELECT * FROM ai_usage").all()).toEqual([]);
  } finally {
    await context.setOffline(false);
    await site.close();
  }
});

test("a recoverable failure retains the current depth, offers retry and reopens the accepted result offline", async ({
  page,
  context,
}) => {
  const site = await readerPreview();
  const release = Promise.withResolvers<void>();
  try {
    await pairPage(page, site);
    let attempts = 0;
    await page.route("**/api/articles/*/summary", async (route) => {
      if (
        route.request().postDataJSON().depth === "brief" &&
        ++attempts === 1
      ) {
        await release.promise;
        await route.fulfill({
          status: 503,
          json: {
            error: "provider_timeout",
            message: "The request timed out.",
          },
        });
      } else await route.continue();
    });
    await row(page, "uncovers a river").press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: "Preparing Brief" }),
    ).toBeVisible();
    await expect(page.locator(".verbatim")).toContainText("East Bracken");
    await expect(button(page, "Read original")).toBeEnabled();
    release.resolve();
    await expect(page.getByText("The request timed out.")).toBeVisible();
    await expect(button(page, "Brief")).toHaveAttribute("aria-current", "step");
    await button(page, "Try again").press("Enter");
    await expect(page.locator(".summary-text")).toContainText("two summers");
    expect(attempts).toBe(2);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator(".summary-text")).toContainText("two summers");
    await expect(button(page, "Try again")).toHaveCount(0);
  } finally {
    release.resolve();
    await context.setOffline(false);
    await site.close();
  }
});

test("reading controls stay grouped, visible and operable at Pixel, desktop and 200% narrow widths", async ({
  page,
}) => {
  test.slow();
  const site = await readerPreview();
  try {
    await pairPage(page, site);
    await setReadingDepths(page, false, false);
    await row(page, "uncovers a river").press("Enter");
    await expect(page.locator(".summary-text")).toContainText("Lark");
    await expect(options(page)).toHaveText(["Essence", "Original"]);
    for (const [width, height, colorScheme] of [
      [430, 867, "dark"],
      [412, 915, "light"],
      [1366, 830, "light"],
      [320, 720, "dark"],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      // matchMedia can notify React after the viewport has changed. Check
      // the intended pane count before measuring two parts of the same page.
      await expect(page.locator(".feed-screen")).toHaveCount(
        width === 1366 ? 1 : 0,
      );
      const [left, right] = await options(page).evaluateAll((els) =>
        els.map((el) => el.getBoundingClientRect().toJSON()),
      );
      expect(right.left - left.right).toBeGreaterThanOrEqual(16);
      expect(right.left - left.right).toBeLessThanOrEqual(28);
      expect(left.top).toBe(right.top);
      expect(left.left).toBeCloseTo(
        (await page.locator(".article-heading").boundingBox())!.x,
        0,
      );
      if (width === 430 || width === 1366) {
        const { violations } = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(
          violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
        ).toEqual([]);
      }
    }
    await button(page, "Back to list").click();
    await page.locator(".list-scroll").evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.locator(".feed-screen[data-away]").waitFor({ state: "hidden" });
    await setReadingDepths(page);
    await row(page, "uncovers a river").press("Enter");
    await expect(page.locator(".summary-text")).toContainText("Lark");
    await page.addStyleTag({ content: ":root{font-size:200%}" });
    await expect(options(page)).toHaveText([
      "Essence",
      "Brief",
      "Understanding",
      "Original",
    ]);
    const bounds = await options(page).evaluateAll((els) =>
      els.map((el) => {
        const { width, height, left, right } = el.getBoundingClientRect();
        return (
          width >= 44 &&
          height >= 44 &&
          left >= 0 &&
          right <= innerWidth &&
          el.scrollWidth <= el.clientWidth + 1
        );
      }),
    );
    expect(bounds).toEqual([true, true, true, true]);
    expect(
      await page
        .locator(".paper-scroll")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await button(page, "Essence").focus();
    await page.keyboard.press("Tab");
    await expect(button(page, "Brief")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(button(page, "Understanding")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button(page, "Understanding")).toHaveAttribute(
      "aria-current",
      "step",
    );
    await expect(page.locator(".summary-text")).toContainText("swifts");
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(button(page, "Back to list")).toBeVisible();
  } finally {
    await site.close();
  }
});

test("a held Original keeps its own coverage until the reader adopts the replacement", async ({
  page,
}) => {
  const site = await readerPreview();
  try {
    await pairPage(page, site);
    const reader = row(page, "Flood defences");
    const href = await reader.getAttribute("href");
    await page.goto(site.url + "/" + href!.replace(/brief$/, "original"));
    await expect(page.locator(".original-body")).toContainText("two storms");
    await expect(options(page)).toHaveText(["Essence", "Brief", "Original"]);
    const source = site.publisher.routes.get("/journal")!.body as string;
    await site.deliverJournal(
      source.replace(
        "The harbour recorded two storms. No repairs were needed.",
        "Read more about the defences",
      ),
    );
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(button(page, "Read updated edition")).toBeVisible();
    await expect(page.locator(".original-body")).toContainText("two storms");
    await expect(options(page)).toHaveCount(0);
    await expect(page.locator(".source-note")).toHaveCount(0);
    await button(page, "Read updated edition").click();
    await expect(page.locator(".original-body")).toHaveText(
      "Read more about the defences",
    );
    await expect(page.locator(".source-note")).toContainText(
      "Too little context",
    );
    await expect(options(page)).toHaveCount(0);
  } finally {
    await site.close();
  }
});
