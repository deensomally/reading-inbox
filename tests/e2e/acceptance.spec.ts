import { expect, test, type Page, type Locator } from "@playwright/test";
import { readingPreview } from "../reading/fixture.ts";
import { pairPage } from "../owner/journey.ts";
import { seed } from "../search/journey.ts";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const y = (element: Locator) =>
  element.evaluate((el) => el.getBoundingClientRect().top);
const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
async function filter(page: Page, label: string) {
  await button(page, "Search and filter").click();
  await button(page, "Filter and sort articles").click();
  await page.getByLabel(label).check();
  await page.getByRole("button", { name: /Show \d+ articles/ }).click();
  await button(page, "Close search").click();
}

test("disclosures keep the activated heading in place above an open neighbouring publication", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 412, height: 915 });
  const site = await readingPreview("dist", true);
  try {
    await pairPage(page, site);
    await expect(page.locator(".feed-entry")).toHaveCount(40);
    await filter(page, "Group by publication");
    const control = (name: string) =>
      page.locator(".group-heading button").filter({ hasText: name });
    const common = control("Common Ground"),
      large = control("Field Record"),
      north = control("Northbound");
    await expect(large).toContainText("38 articles");
    async function toggle(el: Locator, expand: boolean) {
      await expect(el).toHaveAttribute("aria-expanded", String(!expand));
      await expect(el).toBeInViewport();
      const top = await y(el);
      if (info.project.use.hasTouch) await el.tap();
      else await el.press(expand ? "Enter" : "Space");
      await expect(el).toHaveAttribute("aria-expanded", String(expand));
      await settled(page);
      const after = await y(el);
      expect(
        Math.abs(top - after),
        `heading moved from ${top} to ${after}`,
      ).toBeLessThan(2);
      await expect(el).toBeInViewport();
      if (!info.project.use.hasTouch) await expect(el).toBeFocused();
    }
    await toggle(common, false);
    await toggle(north, true);
    await toggle(large, true);
    await expect(page.locator(".inbox-essence").first()).toBeVisible();
    await toggle(large, false);
    await toggle(north, false);
    await toggle(large, true);
    await toggle(common, true);
    await toggle(common, false);
    await toggle(large, false);
  } finally {
    await site.close();
  }
});

test("deep offline Unread returns the surviving next story to its measured position", async ({
  page,
  context,
}) => {
  test.setTimeout(210000);
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto("/#/subscriptions/inbox");
  await expect(button(page, "Search and filter")).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.goto("/#/inbox");
  await expect(page.locator(".row-link")).toHaveCount(8);
  await seed(page, true);
  await context.setOffline(true);
  try {
    await page.goto("/#/subscriptions/unread");
    const pane = page.locator(".list-scroll");
    await expect(page.locator("[data-block]")).toHaveCount(2, {
      timeout: 160000,
    });
    for (let i = 4; i <= 14; i += 2) {
      await pane.evaluate((el) => {
        el.scrollTop = el.scrollHeight - el.clientHeight - 100;
      });
      await expect(page.locator("[data-block]")).toHaveCount(i, {
        timeout: 15000,
      });
    }
    const first = page.locator("#row-rss-03637"),
      next = page.locator("#row-rss-04002");
    await expect(first).toBeAttached();
    await settled(page);
    await first.evaluate((el) => {
      const pane = el.closest(".list-scroll")!;
      pane.scrollTop += el.getBoundingClientRect().top - 14;
    });
    await settled(page);
    await expect(first).toBeInViewport();
    const before = await y(next);
    await expect(next).toBeInViewport();
    if (test.info().project.use.hasTouch) await page.touchscreen.tap(125, 33);
    else await page.mouse.click(125, 33);
    await expect(button(page, "Back to list")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const db = await new Promise<IDBDatabase>((r) => {
            const req = indexedDB.open("reading-box-subscriptions-unpaired");
            req.onsuccess = () => r(req.result);
          });
          const state = db
            .transaction("states")
            .objectStore("states")
            .get("rss-03637");
          db.close();
          return new Promise<boolean>((r) => {
            state.onsuccess = () => r(!!state.result?.opened);
          });
        }),
      )
      .toBe(true);
    await settled(page);
    await button(page, "Back to list").click();
    await expect(first).toHaveCount(0);
    await settled(page);
    console.log(
      "DEEP_UNREAD",
      before,
      await page.evaluate(() => [
        document.activeElement?.id,
        document.querySelector(".list-scroll")?.scrollTop,
        document.getElementById("row-rss-04002")?.getBoundingClientRect().top,
      ]),
    );
    await expect(next).toBeFocused();
    const after = await y(next);
    expect(
      Math.abs(before - after),
      `next story moved from ${before} to ${after}`,
    ).toBeLessThan(2);
    await expect(next).toBeInViewport();

    // Keep an unchanged Essence mounted while refining a search. A broader
    // query starts at the top even when that story moves to page seven.
    // Keyboard focus reveals the auto-hidden reading bar after Back.
    const search = button(page, "Search and filter");
    await search.focus();
    await expect(search).toBeInViewport();
    await search.press("Enter");
    const input = page.getByRole("searchbox");
    const count = page.locator(".count");
    await input.fill("04002 d");
    await expect(count).toHaveAttribute("aria-label", "1 match for 04002 d");
    const essence = next.locator(".inbox-essence");
    await expect(essence).toContainText("04002");
    const retained = await essence.elementHandle();
    await input.fill("04002 dis");
    await expect(count).toHaveAttribute("aria-label", "1 match for 04002 dis");
    await expect(input).toBeFocused();
    await expect(essence).toContainText("04002");
    expect(await essence.evaluate((el, old) => el === old, retained)).toBe(
      true,
    );
    await retained.dispose();
    await input.fill("dispatch");
    await expect(count).toHaveAttribute("aria-label", /matches for dispatch$/);
    await settled(page);
    await expect(page.locator("[data-block]")).toHaveCount(2);
    await expect(next).toHaveCount(0);
    expect(await pane.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(input).toBeFocused();
  } finally {
    await context.setOffline(false);
  }
});

for (const [path, restart] of [
  ["inbox-essences", false],
  ["essence-index", false],
  ["inbox-essences", true],
  ["essence-index", true],
] as const) {
  test(
    "a delayed " +
      path +
      " result cannot roll back the shared cache across tabs" +
      (restart ? " after service restart" : ""),
    async ({ page, context }) => {
      test.slow();
      const site = await readingPreview();
      const started = Promise.withResolvers<void>(),
        release = Promise.withResolvers<void>();
      let held = false;
      const latest =
        "The newly opened river gives floodwater room and helps cool the neighbourhood in summer.";
      await page.route("**/api/" + path + "*", async (route) => {
        if (held) return route.continue();
        held = true;
        const response = await route.fetch();
        started.resolve();
        await release.promise;
        await route.fulfill({ response });
      });
      try {
        await pairPage(page, site);
        if (path === "essence-index") {
          await expect(page.locator(".inbox-essence")).toHaveCount(8);
          await filter(page, "Only articles with an Essence");
        }
        await started.promise;
        if (restart) {
          await site.stop();
          await site.start();
        }
        const changed = site
          .catalog()
          .db.prepare(
            "UPDATE ai_cache SET result=json_set(result,'$.paragraphs[0]',?) WHERE json_extract(result,'$.paragraphs[0]') LIKE 'Opening a buried stretch%'",
          )
          .run(latest);
        expect(changed.changes).toBe(1);
        const other = await context.newPage();
        // Exercise the opposite direction too: an old ordinary page competes
        // with the newer full-library, Essence-only filter result.
        const indexWins = restart && path === "inbox-essences";
        if (indexWins)
          await other.route("**/api/inbox-essences", (r) =>
            r.fulfill({ json: [] }),
          );
        await other.goto(site.url + "/#/subscriptions/inbox");
        if (indexWins) {
          await expect(other.locator(".row-link")).toHaveCount(10);
          await filter(other, "Only articles with an Essence");
        }
        const inTab = (p: Page) => p.locator(".inbox-essence").first();
        await expect(inTab(other)).toHaveText(latest);
        await expect(inTab(page)).toHaveText(latest);
        const old = page.waitForResponse((r) =>
          r.url().includes("/api/" + path),
        );
        release.resolve();
        await (await old).finished();
        await settled(page);
        await other.evaluate(() =>
          navigator.serviceWorker.ready.then(() => true),
        );
        await context.setOffline(true);
        await other.reload();
        await expect(inTab(other)).toHaveText(latest);
        await expect(inTab(page)).toHaveText(latest);
      } finally {
        release.resolve();
        await context.setOffline(false);
        await site.close();
      }
    },
  );
}

test("removing the anchor in deep Saved and in a grouped Archive search keeps the next measured story through offline reload", async ({
  page,
  context,
}, info) => {
  test.setTimeout(210000);
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto("/#/subscriptions/inbox");
  await expect(button(page, "Search and filter")).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.goto("/#/inbox");
  await expect(page.locator(".row-link")).toHaveCount(8);
  await seed(page, true);
  await context.setOffline(true);
  const pane = page.locator(".list-scroll");
  try {
    for (const [name, action, done] of [
      ["saved", "Saved", "Save"],
      ["archive", "Restore", "Archive"],
    ]) {
      if (name === "archive") await page.goto("about:blank");
      await page.goto("/#/subscriptions/" + name);
      await expect(page.locator("[data-block]")).toHaveCount(2, {
        timeout: 160000,
      });
      if (name === "archive") {
        await button(page, "Search and filter").click();
        await page.getByRole("searchbox").fill("dispatch");
        await expect(pane).toHaveAttribute("aria-busy", "false");
        await button(page, "Filter and sort articles").click();
        await page.getByLabel("Group by publication").check();
        await button(page, "Show 1000 articles").click();
        await button(page, "Close search").click();
        await expect(
          page.locator(".group-heading button").first(),
        ).toHaveAttribute("aria-expanded", "true");
      }
      for (let count = 4; count <= 8; count += 2) {
        await pane.evaluate((el) => {
          el.scrollTop = el.scrollHeight - el.clientHeight - 100;
        });
        await expect(page.locator("[data-block]")).toHaveCount(count, {
          timeout: 15000,
        });
      }
      const block = page.locator("[data-block]").last();
      const [id, following] = await block
        .locator(".row-link")
        .evaluateAll((links) => links.slice(4, 6).map((l) => l.id));
      const row = page.locator("#" + id),
        next = page.locator("#" + following);
      await row.evaluate((el) => {
        const pane = el.closest(".list-scroll")!;
        pane.scrollTop +=
          el.closest(".feed-entry")!.getBoundingClientRect().top + 5;
      });
      await settled(page);
      await expect(row).toBeInViewport({ ratio: 1 });
      await expect(next).toBeInViewport();
      const before = await y(next);
      // Locator.tap() scrolls a few extra pixels to satisfy scroll-margin.
      // Use the actual visible row coordinates for the touch reproduction.
      if (info.project.use.hasTouch)
        await page.touchscreen.tap(125, (await y(row)) + 10);
      else {
        await row.evaluate((el) =>
          (el as HTMLElement).focus({ preventScroll: true }),
        );
        await page.keyboard.press("Enter");
      }
      await button(page, action).click();
      await expect(button(page, done)).toBeVisible();
      await page.reload();
      await expect(button(page, done)).toBeVisible();
      if (info.project.use.hasTouch) await button(page, "Back to list").tap();
      else await page.goBack();
      await expect(row).toHaveCount(0);
      await expect(next).toBeFocused();
      await settled(page);
      await expect(next).toBeInViewport();
      expect(Math.abs((await y(next)) - before), name).toBeLessThan(2);
      if (name === "archive") {
        await expect(
          page.locator(".group-heading button").first(),
        ).toHaveAttribute("aria-expanded", "true");
        await pane.evaluate((el) => {
          el.scrollTop = 0;
        });
        await button(page, "Search and filter").click();
        await expect(page.getByRole("searchbox")).toHaveValue("dispatch");
        await button(page, "Close search").click();
        // Expand above an open group which has already been virtualised.
        // Its first measured block must not shift the disclosure a frame later.
        const headings = page.locator(".group-heading button");
        const top = headings.first(),
          second = headings.nth(1);
        const toggle = async (control: Locator) =>
          info.project.use.hasTouch ? control.tap() : control.press("Enter");
        await toggle(top);
        await toggle(second);
        const more = page.locator(".load-more");
        for (const size of [4, 6]) {
          await more.evaluate((el) => (el as HTMLButtonElement).click());
          await expect(page.locator("[data-block]")).toHaveCount(size);
        }
        const before = await y(top);
        await toggle(top);
        await expect(page.locator("[data-block]")).toHaveCount(8);
        await expect(
          page.locator("[data-block]").first().locator(".row-link"),
        ).toHaveCount(20);
        await settled(page);
        expect(Math.abs((await y(top)) - before)).toBeLessThan(2);
        await toggle(top);
        await settled(page);
        expect(Math.abs((await y(top)) - before)).toBeLessThan(2);
        await expect(second).toBeInViewport();
      }
    }
  } finally {
    await context.setOffline(false);
  }
});

test("removing a focused Unread story from a second tab passes focus to its neighbour", async ({
  page,
  context,
}) => {
  const site = await readingPreview();
  try {
    await pairPage(page, site);
    await page.goto(site.url + "/#/subscriptions/unread");
    const links = page.locator(".row-link");
    await expect(links).toHaveCount(10);
    const old = links.first();
    const url = (await old.getAttribute("href"))!.replace(/brief$/, "original");
    const following = page.locator(
      "#" + (await links.nth(1).getAttribute("id")),
    );
    await old.focus();
    await expect(old).toBeFocused();
    const other = await context.newPage();
    await other.goto(site.url + "/" + url);
    await expect(other.locator(".original-body")).toContainText("footbridge");
    await expect(links).toHaveCount(9);
    await page.bringToFront();
    await expect(following).toBeFocused();
    await expect(following).toBeInViewport();
  } finally {
    await site.close();
  }
});
