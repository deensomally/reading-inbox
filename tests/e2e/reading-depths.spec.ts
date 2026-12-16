import { checkReadingDepths } from "../reading/controls.ts";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readingPreview } from "../reading/fixture.ts";
import { pairPage } from "../owner/journey.ts";
import { ownerPreview } from "../owner/preview.ts";
import { machines } from "../owner/hybrid.ts";
import { depthSettings, setReadingDepths } from "../reading/depths.ts";
import { draft, localFixture } from "../ai/qwen-fixture.ts";
import { fixtureFeed } from "../ai/terra-fixture.ts";
import { summaryCacheKey } from "../../service/summaries.ts";
import { betaEngine, qwenEngine } from "../../shared/summary.ts";
import { LocalQwen } from "../../service/local-qwen.ts";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const first = (page: Page) => page.locator(".row-link").first();
const inbox = (page: Page) => button(page, "Back to list").click();
const active = (page: Page) => page.locator("#stage-name");
const focus = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("focus")));
function requests(page: Page) {
  const sent: { depth: string; cachedOnly?: boolean; moreDetail?: boolean }[] =
    [];
  page.on("request", (r) => {
    if (r.url().endsWith("/summary")) sent.push(r.postDataJSON());
  });
  return sent;
}

test("paired reading controls follow all four depth configurations through Original", async ({
  page,
}, info) => {
  test.slow();
  await checkReadingDepths(page, !!info.project.use.hasTouch);
});

test("settings are accessible, operate independently by keyboard and never expose a disabled step in the reading path", async ({
  page,
}) => {
  test.slow();
  const site = await readingPreview();
  try {
    const sent = requests(page);
    await page.setViewportSize({ width: 320, height: 700 });
    await pairPage(page, site);
    await expect(first(page)).toHaveAttribute("href", /brief$/);
    const original = site
      .catalog()
      .db.prepare("SELECT * FROM ai_cache ORDER BY key")
      .all();
    const form = await depthSettings(page);
    await expect(form.brief).toBeChecked();
    await expect(form.understanding).not.toBeChecked();
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      const report = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(
        report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
      ).toEqual([]);
    }
    await page.addStyleTag({ content: ":root{font-size:200%}" });
    expect(
      await form.dialog.evaluate((el) =>
        [
          el,
          ...el.querySelectorAll(".depth-settings,.depth-settings label"),
        ].every((e) => e.scrollWidth <= e.clientWidth + 1),
      ),
    ).toBe(true);
    await form.brief.press("Space");
    await expect(form.brief).not.toBeChecked();
    await expect(form.status).toContainText("Shared with your paired readers");
    await form.close();
    await page.reload();
    await expect(first(page)).toHaveAttribute("href", /essence$/);
    await first(page).press("Enter");
    await expect(page.locator(".summary-text")).toContainText("Lark");
    await expect(page.getByText(/Brief|Understanding/)).toHaveCount(0);
    await expect(button(page, "More detail")).toHaveCount(0);
    await button(page, "Read original").press("Enter");
    await expect(page.locator(".original-body")).toContainText("footbridge");
    await page.goBack();
    await expect(first(page)).toBeFocused();
    await page.goForward();
    await expect(page.locator(".original-body")).toContainText("footbridge");
    expect(sent.every((r) => r.depth === "essence")).toBe(true);
    expect(
      site.catalog().db.prepare("SELECT * FROM ai_cache ORDER BY key").all(),
    ).toEqual(original);
  } finally {
    await site.close();
  }
});

test("an uncached excerpt can open Understanding directly without preparing Brief, then reopen that same reading offline", async ({
  page,
  context,
}) => {
  test.slow();
  const site = await ownerPreview();
  const mock = localFixture();
  const sent = requests(page);
  try {
    await site.upgradeService(false, false, undefined, mock);
    new LocalQwen(site.catalog(), mock.transport).configure(
      "local",
      true,
      0,
      qwenEngine,
    );
    site.publisher.routes.set("/journal", { body: fixtureFeed() });
    site.publisher.routes.set("/inlet", { status: 503 });
    await site.backend().poller.subscribe("local", site.testSource);
    await pairPage(page, site);
    await setReadingDepths(page, false, true);
    expect(mock.calls).toEqual([]);
    await first(page).click();
    await expect(page.locator(".summary-text")).toContainText(draft.point.text);
    await expect(page.locator(".depth-nav")).not.toContainText("Brief");
    await expect(button(page, "2 Understanding")).toBeVisible();
    await button(page, "More detail").click();
    await expect(page.locator(".summary-text")).toContainText(
      draft.explanation.text,
    );
    await expect(
      page.getByText("Summary of the available excerpt."),
    ).toBeVisible();
    await expect(active(page)).toHaveText("Understanding");
    expect(sent.some((r) => r.depth === "brief")).toBe(false);
    const expected = ["essence", "review", "understanding", "review"];
    expect(mock.calls).toEqual(expected);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await inbox(page);
    await setReadingDepths(page, false, false);
    await setReadingDepths(page, false, true);
    await first(page).click();
    await button(page, "2 Understanding").click();
    await expect(page.locator(".summary-text")).toContainText(
      draft.explanation.text,
    );
    await context.setOffline(true);
    await page.reload();
    await expect(active(page)).toHaveText("Understanding");
    await expect(page.locator(".summary-text")).toContainText(
      draft.explanation.text,
    );
    await page.getByText("Supporting passages", { exact: true }).click();
    await expect(page.locator("details[open]")).toContainText(
      "unusually windy",
    );
    expect(mock.calls).toEqual(expected);
  } finally {
    await context.setOffline(false);
    await site.close();
  }
});

test("a failed first offline install recovers on reconnect with the chosen depths and cached readings", async ({
  page,
  context,
}) => {
  const site = await readingPreview();
  const asset = "**/demo/night-train.json*";
  let failed = 0;
  try {
    // Lose just one precache asset after the worker script has registered.
    // The open paired reader can still change settings without reloading.
    await context.route(asset, (route) => {
      failed++;
      return route.fulfill({ status: 503, body: "Outage" });
    });
    await pairPage(page, site);
    await expect(first(page)).toContainText("uncovers a river");
    await expect.poll(() => failed).toBeGreaterThan(0);
    await expect
      .poll(() =>
        page.evaluate(
          async () => !!(await navigator.serviceWorker.getRegistration()),
        ),
      )
      .toBe(false);
    await context.unroute(asset);
    await setReadingDepths(page, false, true);
    await first(page).click();
    await button(page, "2 Understanding").click();
    await expect(page.locator(".summary-text")).toContainText("swifts");
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await context.setOffline(true);
    await page.reload();
    await expect(active(page)).toHaveText("Understanding");
    await expect(page.locator(".summary-text")).toContainText("swifts");
    await expect(page.locator(".depth-nav")).not.toContainText("Brief");
    await expect(button(page, "3 Original")).toBeVisible();
  } finally {
    await context.setOffline(false);
    await site.close();
  }
});

test("old deep links, reload, Forward and a second tab turning off an active stage never start a hidden depth", async ({
  page,
  context,
}) => {
  test.slow();
  const site = await readingPreview();
  const sent = requests(page);
  try {
    await pairPage(page, site);
    const href = await first(page).getAttribute("href");
    const article = href!.slice(0, href!.lastIndexOf("/"));
    const other = await context.newPage();
    await other.goto(site.url + "/#/subscriptions/inbox");
    await first(page).click();
    await expect(active(page)).toHaveText("Brief");
    await expect(page.locator(".summary-text")).toContainText("century");
    sent.length = 0;
    await setReadingDepths(other, false, false);
    await expect(page).toHaveURL(/essence\/cached$/);
    await expect(page.locator(".summary-text")).toContainText("buried");
    await expect(page.locator(".depth-nav")).not.toContainText(
      /Understanding|Brief/,
    );
    await inbox(page);
    await page.goForward();
    await expect(active(page)).toHaveText("Essence");
    await page.reload();
    await expect(page.locator(".summary-text")).toContainText("buried");
    for (const stale of [
      "brief",
      "understanding/detail",
      "understanding/cached",
    ]) {
      await page.goto(site.url + "/" + article + "/" + stale);
      await expect(page).toHaveURL(/essence\/cached$/);
      await expect(page.locator(".summary-text")).toContainText("buried");
    }
    await page.goto(site.url + "/#/subscriptions/inbox");
    const missing = page
      .locator(".row-link")
      .filter({ hasText: "last night train" });
    const uncached = (await missing.getAttribute("href"))!.replace(
      /essence$/,
      "understanding/detail",
    );
    await page.goto(site.url + "/" + uncached);
    await expect(button(page, "Prepare Essence")).toBeVisible();
    expect(sent.every((r) => r.depth === "essence" && r.cachedOnly)).toBe(true);
    const explicit = page.waitForRequest(
      (r) => r.url().endsWith("/summary") && !r.postDataJSON().cachedOnly,
    );
    await page.route("**/api/articles/*/summary", (r) =>
      r.fulfill({
        status: 409,
        json: { error: "disabled", message: "Local generation is paused." },
      }),
    );
    await button(page, "Prepare Essence").click();
    expect((await explicit).postDataJSON().depth).toBe("essence");
    expect(sent.filter((r) => r.depth !== "essence")).toHaveLength(0);
  } finally {
    await site.close();
  }
});

test("switching Brief off and on while an older publisher edition is checked cannot restart that request", async ({
  page,
  context,
}) => {
  test.slow();
  const site = await readingPreview();
  const sent = requests(page);
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  try {
    await pairPage(page, site);
    await expect(page.locator(".inbox-essence")).toHaveCount(8);
    const other = await context.newPage();
    await other.goto(site.url + "/#/subscriptions/inbox");
    await expect(first(other)).toBeVisible();
    const id = (await first(page).getAttribute("href"))!.split("/").at(-2)!;
    const revision = await page.evaluate(async (id) => {
      const name = (await indexedDB.databases()).find(
        (d) =>
          d.name?.startsWith("reading-box-subscriptions-") &&
          !d.name.endsWith("-unpaired"),
      )!.name!;
      const db = await new Promise<IDBDatabase>((resolve) => {
        const open = indexedDB.open(name);
        open.onsuccess = () => resolve(open.result);
      });
      try {
        return await new Promise<string>((resolve, reject) => {
          const tx = db.transaction("articles", "readwrite"),
            store = tx.objectStore("articles"),
            row = store.get(id);
          row.onsuccess = () => {
            const a = row.result;
            store.put({
              ...a,
              needsInferenceCheck: true,
              pageUrl: "https://publisher.example.org/post-0",
            });
            tx.oncomplete = () => resolve(a.bodyHash);
          };
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    }, id);
    let held = false;
    await page.route("**/api/articles/*/original", async (route) => {
      if (!held) {
        held = true;
        started.resolve();
        await release.promise;
      }
      await route.fulfill({ json: { revision } });
    });
    await first(page).click();
    await started.promise;
    await setReadingDepths(other, false, false);
    await expect(page.locator(".summary-text")).toContainText("buried");
    await setReadingDepths(other, true, false);
    await expect(button(page, "2 Brief")).toBeVisible();
    const delivered = page.waitForResponse((r) =>
      r.url().includes("/api/reading-depths"),
    );
    release.resolve();
    // The rejected interval triggers a preference reconciliation.
    await delivered;
    await expect(page).toHaveURL(/essence\/cached$/);
    expect(sent.some((r) => r.depth === "brief")).toBe(false);
  } finally {
    release.resolve();
    await site.close();
  }
});

test("a home reader, a second paired profile and a laptop share independent choices after disconnected edits", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const m = await machines();
  const remote = await browser.newContext();
  const laptop = await browser.newContext();
  const pixel = await remote.newPage(),
    local = await laptop.newPage();
  try {
    await pairPage(page, m.home);
    await pairPage(pixel, m.home);
    await pairPage(local, m.laptop);
    await setReadingDepths(local, false, false);
    await expect
      .poll(() => m.home.catalog().depths.read("local").brief.enabled)
      .toBe(false);
    await focus(page);
    await focus(pixel);
    for (const reader of [page, pixel])
      await expect(first(reader)).toHaveAttribute("href", /essence$/);
    await pixel.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    m.connect(false);
    await remote.setOffline(true);
    const form = await depthSettings(pixel);
    await form.understanding.click();
    await expect(form.status).toContainText("Waiting to sync");
    await form.close();
    await pixel.reload();
    const saved = await depthSettings(pixel);
    await expect(saved.understanding).toBeChecked();
    await expect(saved.brief).not.toBeChecked();
    await saved.close();
    await setReadingDepths(local, true, false);
    await remote.setOffline(false);
    await focus(pixel);
    await expect
      .poll(() => m.home.catalog().depths.read("local").understanding.enabled)
      .toBe(true);
    m.connect(true);
    await m.rep.sync();
    for (const reader of [page, pixel, local]) {
      await focus(reader);
      await expect(first(reader)).toHaveAttribute("href", /brief$/);
      const live = await depthSettings(reader);
      await expect(live.understanding).toBeChecked();
      await expect(live.brief).toBeChecked();
      await live.close();
    }
    expect(m.homeModel.calls).toEqual(["brief", "review"]);
    expect(m.laptopModel.calls).toEqual([]);
    expect(
      new LocalQwen(m.laptop.catalog(), m.laptopModel.transport).settings(
        "local",
      ).enabled,
    ).toBe(false);
  } finally {
    await remote.close();
    await laptop.close();
    await m.close();
  }
});

test("switching off a paid reading offline preserves the original credit, supporting passages, position and short-edition cache", async ({
  page,
  context,
}) => {
  test.slow();
  const site = await readingPreview();
  const catalogue = site.catalog(),
    db = catalogue.db;
  const cache = () => db.prepare("SELECT * FROM ai_cache ORDER BY key").all();
  try {
    // Represent two historic accepted personal-beta readings, including
    // one for a short item which no longer recommends Understanding.
    db.prepare(
      "DELETE FROM ai_cache WHERE json_extract(result,'$.depth')='understanding'",
    ).run();
    for (const { id } of db.prepare("SELECT id FROM articles").all()) {
      const a = catalogue.article("local", String(id));
      if (!/uncovers a river|Mapping the sea/.test(a.title)) continue;
      const key = summaryCacheKey(
        "local",
        a.id,
        a.revision,
        a,
        "understanding",
        betaEngine,
      );
      const paragraphs: string[] = a.paragraphs.slice(0, 3);
      const summary = {
        depth: "understanding",
        engine: betaEngine,
        coverage: a.coverage,
        revision: a.revision,
        paragraphs,
        evidence: paragraphs.map((_, i) => [i + 1]),
        advisory: true,
      };
      db.prepare("INSERT INTO ai_cache VALUES(?,?,?,?)").run(
        key,
        a.id,
        a.revision,
        JSON.stringify(summary),
      );
    }
    const saved = cache();
    await page.setViewportSize({ width: 390, height: 628 });
    await pairPage(page, site);
    await expect(page.locator(".inbox-essence")).toHaveCount(8);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    const settings = await context.newPage();
    await settings.goto(site.url + "/#/subscriptions/inbox");
    await setReadingDepths(settings, false, true);
    await expect(first(page)).toHaveAttribute("href", /essence$/);
    await first(page).click();
    await button(page, "More detail").click();
    const credit = page.locator("#stage-source");
    await expect(credit).toHaveText("AI summary · Personal beta");
    await expect(page.locator(".summary-text")).toContainText(
      "Source review was uncertain",
    );
    const paper = page.locator(".paper-scroll");
    await paper.evaluate((el) => (el.scrollTop = 330));
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const name = (await indexedDB.databases()).find(
            (d) =>
              d.name?.startsWith("reading-box-subscriptions-") &&
              !d.name.endsWith("-unpaired"),
          )!.name!;
          const db = await new Promise<IDBDatabase>((resolve) => {
            const open = indexedDB.open(name);
            open.onsuccess = () => resolve(open.result);
          });
          try {
            return await new Promise<number | undefined>((resolve) => {
              const req = db
                .transaction("positions")
                .objectStore("positions")
                .getAll();
              req.onsuccess = () =>
                resolve(
                  req.result.find((r) => r.id.endsWith("/understanding"))?.top,
                );
            });
          } finally {
            db.close();
          }
        }),
      )
      .toBe(330);
    await context.setOffline(true);
    const form = await depthSettings(settings);
    await form.understanding.click();
    await expect(form.understanding).not.toBeChecked();
    await expect(page.locator(".summary-text")).toContainText(
      "Opening a buried",
    );
    await page.reload();
    await expect(page.locator(".summary-text")).toContainText(
      "Opening a buried",
    );
    await expect(page.locator(".depth-nav")).not.toContainText("Understanding");
    await form.understanding.click();
    await expect(form.understanding).toBeChecked();
    await button(page, "2 Understanding").click();
    await expect(credit).toHaveText("AI summary · Personal beta");
    await expect.poll(() => paper.evaluate((el) => el.scrollTop)).toBe(330);
    await page.getByText("Supporting passages", { exact: true }).click();
    await expect(page.locator("details[open]")).toContainText("For a century");
    await form.close();
    await inbox(page);
    await context.setOffline(false);
    await page
      .locator(".row-link")
      .filter({ hasText: "Mapping the sea" })
      .click();
    await expect(active(page)).toHaveText("Essence");
    await expect(page.locator(".depth-nav")).not.toContainText(
      /Understanding|Brief/,
    );
    await page.getByText("Previously cached depths").click();
    await button(page, "Read cached Understanding").click();
    await expect(credit).toHaveText("AI summary · Personal beta");
    expect(cache()).toEqual(saved);
    expect(db.prepare("SELECT * FROM ai_usage").all()).toEqual([]);
  } finally {
    await context.setOffline(false);
    await site.close();
  }
});
