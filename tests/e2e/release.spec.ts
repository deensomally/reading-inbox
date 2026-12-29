import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { LocalQwen } from "../../service/local-qwen.ts";
import { preparationDefaults } from "../../shared/preparation.ts";
import { qwenEngine } from "../../shared/summary.ts";
import { localFixture } from "../ai/qwen-fixture.ts";
import { fixtureFeed } from "../ai/terra-fixture.ts";
import { pairPage, menu, manage } from "../owner/journey.ts";
import { depthSettings } from "../reading/depths.ts";
import { readingPreview } from "../reading/fixture.ts";
import { checkRelease, batchPreview } from "../reading/release.ts";
import { openUpdatedInbox } from "../upgrade/journey.ts";
import { subscriptionUpgradePreview } from "../upgrade/preview.ts";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const rows = (page: Page) => page.locator(".feed-entry");
test("Essence-first release opens prepared readings, uses the full filtered library and streams checked results on a paired device", async ({
  page,
}, info) => {
  test.slow();
  if (info.project.name === "phone")
    await page.setViewportSize({ width: 412, height: 915 });
  await checkRelease(page, !!info.project.use.hasTouch);
});

test("Essence-first release supports keyboard, reduced motion, enlarged type, light and dark waiting, and the saved default", async ({
  page,
}) => {
  test.slow();
  const fixture = await batchPreview();
  const wait = page.getByLabel("Waiting experience");
  try {
    await pairPage(page, fixture.site, "default");
    await expect(rows(page)).toHaveCount(8);
    const form = await depthSettings(page);
    await expect(page.getByLabel("Default feed")).toHaveValue("essences");
    await expect(wait).toHaveValue("breathe");
    await page.getByLabel("Default feed").selectOption("all");
    await form.close();
    await page.goto("about:blank");
    await page.goto(fixture.site.url + "/#/subscriptions/inbox");
    await expect(rows(page)).toHaveCount(18);
    await button(page, "Essences").focus();
    await page.keyboard.press("Enter");
    await expect(rows(page)).toHaveCount(8);
    await page.getByLabel("Batch size").selectOption("10");
    await button(page, "Prepare more Essences").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("10 requested");
    const orb = page.locator(".breath-orb");
    await expect(orb).toBeVisible();
    const scales = await orb.evaluate((el) => {
      const animation = el.getAnimations()[0];
      animation.pause();
      return [0, 2750, 5500, 8250, 10999].map((n) => {
        animation.currentTime = n;
        return +new DOMMatrix(getComputedStyle(el).transform).a.toFixed(2);
      });
    });
    expect(scales).toEqual([0.68, 0.84, 1, 0.84, 0.68]);
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const choice of ["simple", "quotes", "breathe"]) {
        await wait.selectOption(choice);
        if (choice === "quotes")
          await expect(page.locator("blockquote")).toBeVisible();
        const report = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(
          report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
          colorScheme + choice,
        ).toEqual([]);
      }
    }
    await page.setViewportSize({ width: 320, height: 770 });
    await page.addStyleTag({ content: ":root{font-size:200%}" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(orb).toHaveCSS("animation-name", "none");
    await expect(page.getByText("Breathe gently")).toBeVisible();
    for (const choice of ["breathe", "simple", "quotes"]) {
      await wait.selectOption(choice);
      if (choice === "quotes")
        await expect(button(page, "Play quotes")).toBeVisible();
      await expect
        .poll(() => dialog.evaluate((e) => e.scrollWidth - e.clientWidth))
        .toBeLessThanOrEqual(1);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(
      button(page, "View preparation progress").first(),
    ).toBeVisible();
    await expect
      .poll(() =>
        page
          .locator(".list-scroll")
          .evaluate((e) => e.scrollWidth - e.clientWidth),
      )
      .toBeLessThanOrEqual(1);
    expect(fixture.model.calls).toEqual(["essence"]);
  } finally {
    await fixture.close();
  }
});

test("no further candidates, paused generation, exhausted allowance and lost home have honest recovery messages", async ({
  page,
}) => {
  test.slow();
  const site = await readingPreview();
  const db = site.catalog();
  const ai = new LocalQwen(db, async () => {
    throw Error("Unexpected provider request");
  });
  const prepare = button(page, "Prepare more Essences");
  const close = button(page, "Back to reading");
  try {
    await pairPage(page, site, "default");
    await expect(rows(page)).toHaveCount(8);
    await menu(page);
    await button(page, "Publications").click();
    await page.getByRole("button", { name: /Common Ground/ }).click();
    await expect(rows(page)).toHaveCount(2);
    await prepare.click();
    await expect(page.getByRole("dialog")).toContainText(
      "No eligible articles remain",
    );
    await close.click();
    ai.configure("local", false, 0, qwenEngine);
    await prepare.click();
    await expect(page.getByRole("dialog")).toContainText(
      "Preparation is paused",
    );
    await close.click();
    ai.configure("local", true, 0, qwenEngine);
    db.db
      .prepare("INSERT INTO preparation_days VALUES(?,?)")
      .run(Math.floor(Date.now() / 86400000), 1800000);
    await prepare.click();
    await expect(page.getByRole("dialog")).toContainText(
      "allowance is used up",
    );
    await close.click();
    await site.stop();
    await prepare.click();
    await expect(page.getByRole("dialog")).toContainText("Home PC unavailable");
    await close.click();
    await expect(page.locator(".inbox-essence")).toHaveCount(2);
    await site.start();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.locator(".prepare-more")).toContainText(
      "Home processing time is used up",
    );
  } finally {
    await site.close();
  }
});

test("removal preserves offline cached readings and optionally synchronises just the archive field", async ({
  page,
}) => {
  test.slow();
  const site = await readingPreview();
  try {
    await pairPage(page, site, "default");
    await expect(rows(page)).toHaveCount(8);
    await rows(page).first().locator(".row-link").click();
    await expect(page.locator(".summary-text")).toContainText("Lark");
    await button(page, "Save").click();
    await expect(button(page, "Saved")).toBeVisible();
    await button(page, "Back to list").click();
    const panel = await manage(page);
    const feed = panel
      .locator(".feed-row")
      .filter({ hasText: "Common Ground" })
      .first();
    await feed.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(feed).toContainText(
      "Your subscription with the publisher is unaffected.",
    );
    const archive = feed.getByLabel(
      "Archive existing articles from this publication",
    );
    await expect(archive).not.toBeChecked();
    await archive.check();
    await feed.getByRole("button", { name: "Cancel" }).click();
    await feed.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(archive).not.toBeChecked();
    await archive.check();
    await feed.getByRole("button", { name: "Confirm removal" }).click();
    await expect(feed).toHaveCount(0);
    await button(page, "Close dialog").click();
    await expect(rows(page)).toHaveCount(6);
    await menu(page);
    await page.getByRole("link", { name: "Archive", exact: true }).click();
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).first().locator(".row-link")).toHaveAccessibleName(
      /Saved/,
    );
    await page.context().setOffline(true);
    await page.reload();
    await rows(page).first().locator(".row-link").click();
    await expect(page.locator(".summary-text")).toContainText("Lark");
  } finally {
    await page.context().setOffline(false);
    await site.close();
  }
});

test("PR 20 to 1.0 preserves a paused, paired and populated production profile including cached depth and accounting", async ({
  page,
}) => {
  test.setTimeout(120000);
  const fixture = localFixture();
  const site = await subscriptionUpgradePreview("readingFirst", {
    role: "home",
    transport: fixture.transport,
    tailnet: { host: "desk.private-lab.ts.net", login: "owner@example.org" },
  });
  try {
    const owner = "local";
    site.publisher.routes.set("/journal", { body: fixtureFeed() });
    site.publisher.routes.set("/inlet", { status: 503 });
    const db = site.catalog();
    const service = site.backend();
    await service.poller.subscribe(owner, site.testSource);
    const headers = { authorization: "Bearer " + db.credential(owner) };
    const active = await service.app.inject({
      url: "/api/ai",
      method: "POST",
      headers,
      payload: { enabled: true, capCents: 0, approval: qwenEngine },
    });
    expect(active.statusCode).toBe(200);
    service.replica!.preparation!.configure(owner, {
      ...preparationDefaults,
      paused: true,
      history: false,
    });
    const { id } = db.articles(owner, 1).items[0];
    const revision = db.article(owner, id).revision;
    const result = await service.app.inject({
      url: "/api/articles/" + id + "/summary",
      method: "POST",
      headers,
      payload: { depth: "essence", revision },
    });
    expect(result.statusCode).toBe(200);
    db.db
      .prepare(
        "INSERT INTO ai_usage(id,key,owner,month,state,micros) VALUES(?,?,?,?,?,?)",
      )
      .run(52, "fictional-reserve", owner, "2026-10", "reserved", 17001);
    await pairPage(page, site, "default");
    await expect(page.locator(".inbox-essence")).toHaveCount(1);
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text")).toContainText("inlet");
    await button(page, "Save").click();
    await expect(button(page, "Saved")).toBeVisible();
    await button(page, "Back to list").click();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    const state = () =>
      [
        "ai_usage",
        "ai_cache",
        "preparation_options",
        "settings",
        "browser_devices",
      ].map((t) =>
        site
          .catalog()
          .db.prepare("SELECT * FROM " + t + " ORDER BY rowid")
          .all(),
      );
    const before = state();
    await page.goto("about:blank");
    await site.publishCurrent();
    await openUpdatedInbox(page, site.url);
    await expect(button(page, "Essences")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.locator(".inbox-essence")).toHaveCount(1);
    await expect(page.locator(".row-link")).toHaveAccessibleName(/Saved/);
    await menu(page);
    await button(page, "Essence preparation").click();
    await expect(button(page, "Resume preparation")).toBeVisible();
    await expect(
      page.getByLabel("Prepare older articles as I read"),
    ).not.toBeChecked();
    await expect(page.getByLabel("Daily minutes")).toHaveValue("30");
    await button(page, "Close dialog").click();
    const form = await depthSettings(page);
    await expect(form.brief).toBeChecked();
    await expect(form.understanding).not.toBeChecked();
    await form.close();
    expect(state()).toEqual(before);
    await page.context().setOffline(true);
    await page.reload();
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text")).toContainText("inlet");
    expect(fixture.calls).toEqual(["essence", "review", "brief", "review"]);
  } finally {
    await page.context().setOffline(false);
    await site.close();
  }
});

test("an empty quote history falls back to progress and a new Essence arrives with its text without moving the reader", async ({
  page,
}) => {
  test.slow();
  const fixture = await batchPreview(false);
  try {
    await pairPage(page, fixture.site, "default");
    await expect(page.locator(".inbox-essence")).toHaveCount(8);
    await button(page, "Prepare more Essences").click();
    await expect(page.getByRole("dialog")).toContainText("Generating Essence");
    await page.getByLabel("Waiting experience").selectOption("quotes");
    await expect(
      page.getByRole("progressbar", { name: "Articles processed" }),
    ).toBeVisible();
    await expect(page.locator(".past-passage")).toHaveCount(0);
    await button(page, "Back to reading").click();
    const anchor = page.getByRole("heading", {
      name: "The ferry that runs on library time",
    });
    await expect(anchor).toBeInViewport();
    const initial = await anchor.evaluate((h) => h.getBoundingClientRect().top);
    const bare = page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const observer = new MutationObserver(() => {
            const tide = Array.from(
              document.querySelectorAll(".feed-entry"),
            ).find((node) => node.textContent?.includes("Tide report 8"));
            if (tide) {
              observer.disconnect();
              resolve(!tide.querySelector(".inbox-essence"));
            }
          });
          observer.observe(document.querySelector(".feed-column")!, {
            childList: true,
            subtree: true,
          });
        }),
    );
    fixture.steps[0].resolve();
    fixture.steps[1].resolve();
    await expect(rows(page)).toHaveCount(9, { timeout: 15000 });
    expect(await bare).toBe(false);
    await expect
      .poll(async () =>
        Math.abs(
          (await anchor.evaluate((h) => h.getBoundingClientRect().top)) -
            initial,
        ),
      )
      .toBeLessThan(2);
    // At the end of a long list the header has retreated. Use the footer
    // without scrolling back up or disturbing the anchor we just measured.
    const footer = page.getByRole("region", { name: "Prepare more" });
    await footer
      .getByRole("button", { name: "View preparation progress" })
      .click();
    await expect(page.getByRole("dialog")).toContainText("1 ready");
    await expect(page.locator(".past-passage")).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});

test("lost starts and cancellations distinguish an uncommitted request from an accepted one without resubmitting", async ({
  page,
}) => {
  test.slow();
  const f = await batchPreview();
  const dialog = page.getByRole("dialog");
  let starts = 0,
    cancellations = 0;
  try {
    await pairPage(page, f.site, "default");
    await expect(rows(page)).toHaveCount(8);
    await page.route("**/api/preparation/batch", async (route) => {
      const r = route.request();
      if (r.method() !== "POST") return route.continue();
      const action = r.postDataJSON().action;
      if (action !== "start" && action !== "cancel") return route.continue();
      // First lose the request before the home transaction. On an
      // explicit second tap lose only the acknowledgement after commit.
      if ((action === "start" ? ++starts : ++cancellations) === 2)
        await route.fetch();
      await route.abort("failed");
    });
    await button(page, "Prepare more Essences").click();
    await expect(dialog).toContainText("No new batch confirmed");
    await expect(dialog.getByRole("progressbar")).toHaveCount(0);
    expect(f.model.calls).toEqual([]);
    expect(starts).toBe(1);
    await button(page, "Back to reading").click();
    await button(page, "Prepare more Essences").click();
    await expect(dialog).toContainText("Generating Essence", {
      timeout: 15000,
    });
    await expect(dialog).not.toContainText("No new batch confirmed");
    await button(page, "Cancel remaining work").click();
    await expect(dialog).toContainText("Cancellation not confirmed");
    expect(cancellations).toBe(1);
    await button(page, "Cancel remaining work").click();
    await expect(dialog).toContainText("5 cancelled");
    await expect(dialog).not.toContainText("Cancellation not confirmed");
    expect(f.model.calls).toEqual(["essence"]);
    expect([starts, cancellations]).toEqual([2, 2]);
  } finally {
    await f.close();
  }
});

test("manual preparation stays in reach on either feed before paging, even with 44 cached Essences", async ({
  page,
}, info) => {
  test.slow();
  const fixture = await batchPreview(false, true);
  const touch = info.project.use.hasTouch;
  if (touch) await page.setViewportSize({ width: 412, height: 915 });
  const pane = page.locator(".list-scroll");
  const prepare = button(page, "Prepare Essences");
  const more = button(page, "Show more articles");
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Prepare more Essences" });
  const position = () => pane.evaluate((el) => el.scrollTop);
  const open = async () => {
    const before = await position();
    await expect(prepare).toBeInViewport({ ratio: 1 });
    if (touch) await prepare.tap();
    else await prepare.press("Enter");
    await expect(dialog.getByLabel("Batch size")).toHaveValue("5");
    await expect(confirm).toBeInViewport();
    expect(await position()).toBe(before);
  };
  try {
    await pairPage(page, fixture.site, "default");
    await expect(page.locator(".inbox-essence")).toHaveCount(40);
    await expect(more).toHaveCount(1);
    expect(await position()).toBe(0);
    await open();
    await button(page, "Close dialog").click();
    if (!touch) await expect(prepare).toBeFocused();
    const settings = await depthSettings(page);
    await page.getByLabel("Load more articles as I scroll").uncheck();
    await settings.close();
    await page.reload();
    await expect(page.locator(".inbox-essence")).toHaveCount(40);
    await expect(more).toHaveCount(1);
    expect(await position()).toBe(0);
    await open();
    await page.keyboard.press("Escape");
    await button(page, "All articles").click();
    await expect(rows(page)).toHaveCount(40);
    await pane.evaluate((el) => {
      el.scrollTop = 1150;
    });
    await expect(page.locator(".reading-bar")).not.toBeInViewport();
    await open();
    await button(page, "Close dialog").click();
    expect(await position()).toBe(1150);
    await button(page, "Essences").click();
    await expect(page.locator(".inbox-essence")).toHaveCount(40);
    expect(fixture.model.calls).toEqual([]);
    // Neither pagination mode needs a single tap on Show more articles.
    await open();
    if (touch) await confirm.tap();
    else await confirm.click();
    await expect(dialog).toContainText("5 requested");
    await expect(dialog).toContainText("Generating Essence", {
      timeout: 15000,
    });
    await button(page, "Back to reading").click();
    await expect(more).toHaveCount(1);
    await expect(rows(page)).toHaveCount(40);
    await page
      .locator(".feed-modes")
      .getByRole("button", { name: "View preparation progress" })
      .click();
    await expect(dialog).toContainText("5 requested");
    expect(fixture.model.calls).toEqual(["essence"]);
  } finally {
    await fixture.close();
  }
});

test("One feed opens headlines before local preparation, fills them in and respects a later pause", async ({
  page,
}) => {
  test.slow();
  const fixture = await batchPreview(false);
  const { site, steps, model } = fixture;
  const setup = button(page, "Use one feed and start preparation");
  const prep = site.backend().replica!.preparation!;
  const settings = {
    ...preparationDefaults,
    fresh: false,
    paused: true,
    minutes: 17,
    batch: 4,
  };
  const prepare = async () => {
    await menu(page);
    await button(page, "Essence preparation").click();
  };
  try {
    prep.configure("local", settings);
    await pairPage(page, site, "default");
    await expect(rows(page)).toHaveCount(8);
    const form = await depthSettings(page);
    await page.getByLabel("Load more articles as I scroll").uncheck();
    await form.close();
    await prepare();
    await expect(setup).toBeEnabled();
    // A change on another device must not be overwritten by a stale dialog.
    prep.configure("local", { ...settings, minutes: 19 });
    await setup.click();
    await expect(page.getByText(/changed on another reader/)).toBeVisible();
    await expect(rows(page)).toHaveCount(8);
    await expect(page.getByLabel("Daily minutes")).toHaveValue("19");
    await setup.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(18);
    await expect(page.locator(".feed-modes, .feed-tools")).toHaveCount(0);
    expect(prep.hint("local")).toEqual({
      active: true,
      initial: 100,
      batch: 25,
    });
    await expect(page.locator(".inbox-essence")).toHaveCount(8);
    await expect(rows(page).first()).toContainText("Tide report 8");
    await expect(rows(page).first().locator(".inbox-essence")).toHaveCount(0);
    await expect
      .poll(() => model.calls, { timeout: 15000 })
      .toEqual(["essence"]);
    steps[0].resolve();
    await expect(page.locator(".list-scroll")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    steps[1].resolve();
    await page
      .getByRole("button", { name: "1 new Essence", exact: true })
      .click({ timeout: 20000 });
    await expect(rows(page).first().locator(".inbox-essence")).toBeVisible({
      timeout: 20000,
    });
    await prepare();
    await expect(
      page.getByLabel("Automatically prepare new articles"),
    ).toBeChecked();
    await expect(page.getByLabel("Daily minutes")).toHaveValue("19");
    await button(page, "Pause preparation").click();
    await expect(button(page, "Resume preparation")).toBeEnabled();
    const keepReady = page.getByLabel("Keep the latest 100 ready");
    await keepReady.check();
    await button(page, "Save preparation").click();
    await expect(page.getByText(/used · No daily limit/)).toBeVisible();
    await expect(page.getByText(/Latest inbox ·/)).toBeVisible();
    await expect(page.getByLabel("Daily minutes")).toHaveCount(0);
    await expect(button(page, "Resume preparation")).toBeEnabled();
    await button(page, "Close dialog").click();
    await page.goto("about:blank");
    await page.goto(site.url + "/#/subscriptions/inbox");
    await expect(rows(page)).toHaveCount(18);
    await expect(page.locator(".feed-modes, .feed-tools")).toHaveCount(0);
    await expect(rows(page).first().locator(".inbox-essence")).toBeVisible();
    // A discarded older tab may still have the two-tab Essence filter.
    await page.addInitScript(() => {
      const state = history.state;
      if (state?.listContext) {
        state.listContext.options.essence = true;
        history.replaceState(state, "");
      }
    });
    await page.reload();
    await expect(rows(page)).toHaveCount(18);
    await button(page, "Search and filter").click();
    await button(page, "Prepare Essences").click();
    await expect(
      page.getByRole("dialog", { name: "Prepare Essences" }),
    ).toBeVisible();
    await button(page, "Close dialog").click();
    await button(page, "Close search").click();
    const saved = await depthSettings(page);
    await expect(page.getByLabel("Default feed")).toHaveValue("single");
    await expect(
      page.getByLabel("Load more articles as I scroll"),
    ).toBeChecked();
    await page.getByLabel("Default feed").selectOption("all");
    await saved.close();
    await expect(button(page, "All articles")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(prep.hint("local").active).toBe(false);
  } finally {
    await fixture.close();
  }
});
