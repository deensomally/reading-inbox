import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { ownerPreview } from "../owner/preview.ts";
import { rss, example } from "../feeds/publisher.ts";
import { LocalQwen } from "../../service/local-qwen.ts";
import { qwenEngine } from "../../shared/summary.ts";
import { readingPreview } from "../reading/fixture.ts";
import { pairPage, menu, manage, addFeed } from "../owner/journey.ts";
import { fixtureFeed } from "../ai/terra-fixture.ts";
import { draft, localFixture } from "../ai/qwen-fixture.ts";
import { subscriptionUpgradePreview } from "../upgrade/preview.ts";
import { machines } from "../owner/hybrid.ts";
import { preparationDefaults } from "../../shared/preparation.ts";
import { used } from "../../service/preparation-store.ts";
import { settleMs } from "../../src/data/reading-window.ts";

const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
const entries = (p: Page) => p.locator(".feed-entry");
const close = (p: Page) => button(p, "Close dialog").click();
const search = (p: Page) => button(p, "Search and filter").click();
async function scan(page: Page, view: string) {
  const report = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
    view,
  ).toEqual([]);
}
test("minimal live inbox, actions, retained Essences, publication browsing and keyboard focus", async ({
  page,
}) => {
  test.slow();
  const site = await readingPreview();
  try {
    await pairPage(page, site);
    await expect(entries(page)).toHaveCount(10);
    await expect(page.locator(".inbox-essence")).toHaveCount(8);
    await expect(page.locator(".reading-bar button")).toHaveCount(2);
    await expect(page.locator(".feed-column")).not.toContainText(
      /Verbatim|AI Essence|Qwen|Photograph|Tess Alder/,
    );
    await expect(entries(page).nth(3).locator(".inbox-essence")).toHaveCount(0);
    await expect(entries(page).nth(4)).toContainText("Excerpt");
    expect(
      await page.locator(".reading-bar").evaluate((e) => e.clientHeight),
    ).toBeLessThan(78);
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await scan(page, "live dark");
    const drawer = await menu(page);
    await expect(drawer.getByRole("link", { name: "Inbox" })).toContainText(
      "10",
    );
    await expect(drawer).not.toContainText("Fictional demo");
    await scan(page, "drawer");
    await button(page, "Publications").click();
    await page.getByRole("button", { name: /Common Ground/ }).click();
    await expect(entries(page)).toHaveCount(2);
    await button(page, "Clear all filters").click();
    await expect(entries(page)).toHaveCount(10);
    const first = page.locator(".row-link").first();
    await first.focus();
    await first.press("Shift+F10");
    await scan(page, "actions");
    await button(page, "Save").click();
    await expect(first).toHaveAccessibleName(/Saved/);
    await menu(page);
    await page.getByRole("link", { name: "Saved", exact: true }).click();
    await expect(entries(page)).toHaveCount(1);
    await page.locator(".entry-actions").click();
    await button(page, "Archive").click();
    await expect(first).toHaveAccessibleName(/Saved, Archived/);
    await button(page, "Undo").click();
    await expect(first).not.toHaveAccessibleName(/Archived/);
    await page.locator(".entry-actions").click();
    await page
      .getByRole("link", { name: /Read original of What happens/ })
      .click();
    await expect(page.locator(".original-body")).toContainText("count swifts");
    await button(page, "Back to list").click();
    await expect(first).toBeFocused();
    await menu(page);
    await page.getByRole("link", { name: "Inbox", exact: true }).click();
    await page.emulateMedia({ colorScheme: "light" });
    await scan(page, "live light");
    await search(page);
    await expect(page.getByRole("searchbox")).toBeFocused();
    await button(page, "Filter and sort articles").click();
    await page.getByLabel("Only articles with an Essence").check();
    await scan(page, "filters");
    await button(page, "Show 8 articles").click();
    await expect(entries(page)).toHaveCount(8);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.context().setOffline(true);
    await first.click();
    await expect(page.locator(".verbatim blockquote")).toContainText(
      "the Lark",
    );
    await button(page, "1 Essence").click();
    await expect(page.locator(".summary-text")).toContainText("the Lark");
    await page.reload();
    await button(page, "Back to list").click();
    await expect(page.locator(".inbox-essence")).toHaveCount(8);
    await expect(first).toBeFocused();
    await button(page, "Clear all filters").click();
    await expect(entries(page)).toHaveCount(10);
  } finally {
    await page.context().setOffline(false);
    await site.close();
  }
});

test("a Pixel-sized swipe, long press, vertical scroll, edge navigation and reduced motion", async ({
  page,
}) => {
  test.slow();
  const site = await readingPreview();
  try {
    await page.setViewportSize({ width: 412, height: 915 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await pairPage(page, site);
    await expect(page.locator(".inbox-essence")).toHaveCount(8);
    const card = entries(page).first();
    const act = async (
      x: number,
      y: number,
      dx: number,
      dy: number,
      hold = false,
    ) => {
      const p = {
        pointerType: "touch",
        pointerId: 9,
        isPrimary: true,
        clientX: x,
        clientY: y,
      };
      await card.dispatchEvent("pointerdown", p);
      if (hold)
        await page.getByRole("dialog", { name: "Article actions" }).waitFor();
      const q = { ...p, clientX: x + dx, clientY: y + dy };
      await card.dispatchEvent("pointermove", q);
      await card.dispatchEvent("pointerup", q);
    };
    await act(120, 170, 30, 100);
    await act(4, 124, 98, 0);
    await act(250, 130, -32, 5);
    await expect(page.locator(".change-notice")).not.toBeVisible();
    await act(100, 120, 164, 3);
    await expect(card.locator(".row-link")).toHaveAccessibleName(/Saved/);
    await button(page, "Undo").click();
    await expect(card.locator(".row-link")).not.toHaveAccessibleName(/Saved/);
    await act(270, 100, -145, 6);
    await expect(entries(page)).toHaveCount(9);
    await button(page, "Undo").click();
    await expect(entries(page)).toHaveCount(10);
    await act(150, 137, 0, 0, true);
    await expect(
      page.getByRole("link", { name: /Read original of/ }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    const list = page.locator(".list-scroll");
    await list.evaluate((e) => {
      e.scrollTop = 370;
    });
    const header = page.locator(".reading-bar");
    await expect(header).not.toBeInViewport();
    await list.evaluate((e) => {
      e.scrollTop -= 9;
    });
    await expect(header).not.toBeInViewport();
    await list.evaluate((e) => {
      e.scrollTop -= 45;
    });
    await expect(header).toBeInViewport();
    await expect(header).toHaveCSS("transition-duration", "0s");
    await list.evaluate((e) => {
      e.scrollTop = 0;
    });
    await page.setViewportSize({ width: 320, height: 780 });
    await page.addStyleTag({ content: ":root{font-size:200%}" });
    const fits = () =>
      page.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".reading-bar,.entry-body,.row-link,.reading-bar h1",
          ),
        ].every((el) => el.scrollWidth <= el.clientWidth + 1),
      );
    await expect.poll(fits).toBe(true);
  } finally {
    await site.close();
  }
});

test("personal AI beta upgrades the released hybrid PWA with pairing, local activation and checked readings intact", async ({
  page,
}) => {
  test.setTimeout(120000);
  const fixture = localFixture();
  const site = await subscriptionUpgradePreview("hybrid", {
    role: "home",
    transport: fixture.transport,
    tailnet: { host: "desk.private-lab.ts.net", login: "owner@example.org" },
  });
  try {
    site.publisher.routes.set("/journal", { body: fixtureFeed() });
    site.publisher.routes.set("/inlet", { status: 503 });
    await pairPage(page, site);
    const dialog = await manage(page);
    await dialog.getByText("AI summary settings", { exact: true }).click();
    await dialog.getByLabel("Enable local summaries").check();
    await button(page, "Save local settings").click();
    await expect(dialog.getByText("Local generation is on.")).toBeVisible();
    await close(page);
    await addFeed(page, site.testSource, "Field reports");
    await expect(page.locator(".inbox-essence")).toContainText("Local Qwen", {
      timeout: 15000,
    });
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    await button(page, "Save").click();
    await expect(button(page, "Saved")).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    const prior = site
      .catalog()
      .db.prepare("SELECT value FROM settings WHERE name='qwen/local'")
      .get();
    const cache = site
      .catalog()
      .db.prepare("SELECT * FROM ai_cache ORDER BY key")
      .all();
    expect(cache).toHaveLength(2);
    await page.goto("about:blank");
    await site.publishCurrent();
    await page.goto(site.url + "/api/open.html");
    await expect(button(page, "Open menu")).toBeVisible();
    await expect(entries(page).first()).toContainText(draft.point.text);
    await expect(entries(page).first()).not.toContainText("Local Qwen");
    await expect(page.locator(".row-link")).toHaveAccessibleName(/Saved/);
    expect(
      site
        .catalog()
        .db.prepare("SELECT value FROM settings WHERE name='qwen/local'")
        .get(),
    ).toEqual(prior);
    expect(
      site.catalog().db.prepare("SELECT * FROM ai_cache ORDER BY key").all(),
    ).toEqual(cache);
    expect(
      site.catalog().db.prepare("SELECT * FROM preparation_window").all(),
    ).toEqual([]);
    await menu(page);
    await button(page, "Essence preparation").click();
    await expect(
      page.getByLabel("Prepare older articles as I read"),
    ).not.toBeChecked();
    await expect(page.getByLabel("New articles and revisions")).toBeChecked();
    await expect(page.getByLabel("Daily minutes")).toHaveValue("30");
    await close(page);
    await page.context().setOffline(true);
    await page.reload();
    await expect(entries(page).first()).toContainText(draft.point.text);
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    expect(fixture.calls).toEqual(["essence", "review", "brief", "review"]);
    expect(used(site.catalog().db, Date.now())).toBe(0);
  } finally {
    await page.context().setOffline(false);
    await site.close();
  }
});

test("only settled visible demand crosses from an independent laptop, active readers get the same reviewed Essence", async ({
  page,
  context,
}) => {
  test.slow();
  const m = await machines();
  const home = await context.newPage();
  const posts: unknown[] = [];
  try {
    await pairPage(home, m.home);
    await menu(home);
    await button(home, "Essence preparation").click();
    await button(home, "Pause preparation").click();
    await expect(button(home, "Resume preparation")).toBeEnabled();
    await home.getByLabel("Prepare older articles as I read").check();
    await home.getByLabel("Initial buffer").fill("8");
    await home.getByLabel("Next batch").fill("4");
    await button(home, "Save preparation").click();
    await expect(home.getByText("Preparation settings saved.")).toBeVisible();
    await expect(home.getByLabel("Initial buffer")).toHaveValue("8");
    await button(home, "Resume preparation").click();
    await expect(button(home, "Pause preparation")).toBeVisible();
    await scan(home, "preparation");
    await pairPage(page, m.laptop);
    page.on("request", (r) => {
      if (r.url().endsWith("preparation/window") && r.method() === "POST")
        posts.push(r.postDataJSON());
    });
    await search(page);
    const input = page.getByRole("searchbox");
    for (const term of ["in", "report", "transient", "jun", "inlet"])
      await input.fill(term);
    await expect(entries(page)).toHaveCount(1);
    expect(posts).toEqual([]);
    await expect.poll(() => posts.length, { timeout: settleMs + 9000 }).toBe(1);
    expect(JSON.stringify(posts)).not.toMatch(/report|inlet|transient|jun/);
    await expect
      .poll(() => m.homeModel.calls)
      .toEqual(["brief", "review", "essence", "review"]);
    await close(home);
    await m.rep.sync();
    await expect(page.locator(".inbox-essence")).toContainText(
      draft.point.text,
      { timeout: 14000 },
    );
    await expect(home.locator(".inbox-essence")).toContainText(
      draft.point.text,
      { timeout: 14000 },
    );
    expect(m.laptopModel.calls).toEqual([]);
    expect(m.homeModel.calls).toHaveLength(4);
    expect(m.home.backend().replica!.preparation!.hint("local")).toMatchObject({
      active: true,
      initial: 8,
      batch: 4,
    });
    expect(
      m.laptop.backend().replica!.preparation!.hint("local"),
    ).toMatchObject({ active: false, initial: preparationDefaults.initial });
  } finally {
    await home.close();
    await m.close();
  }
});

test("new results and deliveries above a visible headline preserve the reading position through Back", async ({
  page,
}) => {
  test.slow();
  const mock = localFixture();
  const site = await ownerPreview(false, "dist", undefined, false, {
    role: "home",
    tailnet: { host: "fixture.home.ts.net", login: "owner@example.org" },
    transport: mock.transport,
  });
  async function deliver(from: number, count: number) {
    const path = "/stories" + from;
    const items = Array.from({ length: count }, (_, i) => {
      const number = from + i;
      return (
        fixtureFeed("Field bulletin " + number)
          .split("<item>")[1]
          .split("</item>")[0]
          .replace("<guid>inlet", "<guid>observation" + number)
          .replace("/inlet", "/inlet" + number) +
        "<pubDate>" +
        new Date(Date.UTC(2026, 9, 1, number)).toISOString() +
        "</pubDate></item>"
      );
    })
      .map((s) => "<item>" + s)
      .join("");
    site.publisher.routes.set(path, {
      body: rss(
        items,
        "<copyright>https://creativecommons.org/licenses/by/4.0/</copyright>",
      ),
    });
    await site
      .backend()
      .poller.subscribe("local", example.replace("/feed", path));
  }
  try {
    await deliver(1, 85);
    const db = site.catalog();
    const ai = new LocalQwen(db, mock.transport);
    ai.configure("local", true, 0, qwenEngine);
    site
      .backend()
      .replica!.preparation!.configure("local", {
        ...preparationDefaults,
        fresh: false,
      });
    await pairPage(page, site);
    await expect(entries(page)).toHaveCount(40);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const pane = page.locator(".list-scroll");
    const first = page.getByRole("heading", {
      name: "Field bulletin 85",
      exact: true,
    });
    await expect(first).toBeVisible();
    const reading = page.getByRole("heading", {
      name: "Field bulletin 62",
      exact: true,
    });
    await reading.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(reading).toBeInViewport();
    const top = await reading.evaluate((el) => el.getBoundingClientRect().top);
    const delta = () =>
      reading.evaluate(
        (el, y) => Math.abs(el.getBoundingClientRect().top - y),
        top,
      );
    const a = db
      .articles("local", 100)
      .items.find((a) => a.title === "Field bulletin 85")!;
    await ai.request("local", a.id, a.revision, "essence");
    await expect(page.locator(".inbox-essence").first()).toContainText(
      draft.point.text,
      { timeout: 15000 },
    );
    await expect.poll(delta).toBeLessThan(2);
    await deliver(100, 22);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(
      page.getByRole("heading", { name: "Field bulletin 121", exact: true }),
    ).toBeVisible({ timeout: 15000 });
    await expect(reading).toBeInViewport();
    await expect.poll(delta).toBeLessThan(2);
    const origin = await reading.locator("..").getAttribute("id");
    const before = await pane.evaluate((el) => el.scrollTop);
    await reading.click();
    await expect(page.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    await button(page, "Back to list").click();
    await expect(page.locator("#" + origin)).toBeFocused();
    await expect.poll(delta).toBeLessThan(2);
    await expect
      .poll(() => pane.evaluate((el, y) => Math.abs(el.scrollTop - y), before))
      .toBeLessThan(2);
  } finally {
    await site.close();
  }
});
