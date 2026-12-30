import { test, expect } from "@playwright/test";
import { ownerPreview } from "../owner/preview.ts";
import { rss, example } from "../feeds/publisher.ts";
import { LocalQwen } from "../../service/local-qwen.ts";
import { qwenEngine } from "../../shared/summary.ts";
import { pairPage } from "../owner/journey.ts";
import { fixtureFeed } from "../ai/terra-fixture.ts";
import { draft, localFixture } from "../ai/qwen-fixture.ts";
import { preparationDefaults } from "../../shared/preparation.ts";

test("One feed stages live arrivals at mid-scroll and applies a combined update just once", async ({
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
    site.backend().replica!.preparation!.configure("local", {
      ...preparationDefaults,
      fresh: false,
    });
    await page.addInitScript(() =>
      localStorage.setItem("reading-box.default-feed", "single"),
    );
    await pairPage(page, site, "default");
    const pane = page.locator(".list-scroll"),
      rows = page.locator(".feed-entry");
    const line = page.getByRole("heading", {
      name: "Field bulletin 62",
      exact: true,
    });
    const pill = page.locator(".feed-updates button");
    const idFor = (num: number) =>
      db
        .articles("local", 500)
        .items.find((a) => a.title === "Field bulletin " + num)!;
    const prepare = async (num: number) => {
      const a = idFor(num);
      await ai.request("local", a.id, a.revision, "essence");
      // The first delivery must arrive on the existing background timer.
      if (num !== 85)
        await page.evaluate(() =>
          window.dispatchEvent(new Event("essenceavailable")),
        );
    };
    await expect(rows).toHaveCount(40);
    await expect(page.locator(".entry-original")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await line.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const top = await line.evaluate((el) => el.getBoundingClientRect().top);
    const stay = () =>
      expect
        .poll(() =>
          line.evaluate(
            (el, y) => Math.abs(el.getBoundingClientRect().top - y),
            top,
          ),
        )
        .toBeLessThan(2);
    // The initial delivery spans multiple pages. Scrolling the first one
    // must never count the remaining pages as incoming content.
    await expect(pane).toHaveAttribute("aria-busy", "false", {
      timeout: 15000,
    });
    await expect(pill).toHaveCount(0);
    await stay();
    await prepare(85);
    await expect(pill).toHaveText("1 new Essence", { timeout: 14000 });
    await expect(pill).toBeInViewport();
    await stay();
    await expect(page.locator(".inbox-essence")).toHaveCount(0);
    const date = await rows.first().locator("time").getAttribute("datetime");
    await pill.click();
    const back = page.getByRole("button", { name: "Back to reading" });
    const atTop = () =>
      expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(0);
    await atTop();
    await expect(rows.first().locator(".fresh-line")).toHaveText("New Essence");
    await expect(rows.first().locator("time")).toHaveAttribute(
      "datetime",
      date!,
    );
    await back.click();
    await stay();
    await expect(rows.first()).toContainText(draft.point.text);
    await expect(pill).toHaveCount(0);
    await deliver(100, 2);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(pill).toHaveText("2 new articles", { timeout: 15000 });
    await prepare(101);
    await prepare(84);
    await expect(pill).toHaveText("2 new articles · 1 new Essence", {
      timeout: 14000,
    });
    await deliver(102, 1);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(pill).toHaveText("3 new articles · 1 new Essence", {
      timeout: 14000,
    });
    await expect(page.locator(".feed-entry").first()).toContainText(
      "Field bulletin 85",
    );
    await stay();
    await expect(pill).toBeInViewport();
    await pill.click();
    await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(rows.first()).toContainText("Field bulletin 102");
    await expect(rows.nth(1)).toContainText(draft.point.text);
    await expect(rows.nth(3)).toContainText("Field bulletin 84");
    await expect(rows.nth(3)).toContainText(draft.point.text);
    await expect(rows.nth(3)).toHaveAttribute("data-new-essence", "true");
    await expect(page.locator(".fresh-line")).toHaveCount(1);
    await expect(rows.nth(4)).toContainText("Field bulletin 85");
    await expect(pill).toHaveCount(0);
    await pane.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(rows.nth(41)).toBeAttached();
    const ids = await rows.evaluateAll((els) =>
      els.map((e) => (e as HTMLElement).dataset.articleId),
    );
    expect(new Set(ids).size).toBe(ids.length);
    await page.reload();
    await expect(rows.first()).toContainText("Field bulletin 102");
    await expect(rows.nth(1)).toContainText(draft.point.text);
    await expect(pill).toHaveCount(0);
    await expect(rows.nth(3)).toContainText("Field bulletin 85");
    await expect(page.locator(".fresh-line")).toHaveCount(0);
    await pane.evaluate((el) => el.scrollTo(0, 0));
    await atTop();
    await deliver(103, 80);
    await deliver(183, 80);
    await page.reload();
    await expect(pane).toHaveAttribute("aria-busy", "false", {
      timeout: 20000,
    });
    await pane.evaluate((el) => el.scrollTo(0, 0));
    await expect(rows.first()).toContainText("Field bulletin 262", {
      timeout: 20000,
    });
    const deep = page.getByRole("heading", {
      name: "Field bulletin 23",
      exact: true,
    });
    await expect
      .poll(
        async () => {
          if (await deep.count()) return true;
          await pane.evaluate((el) => (el.scrollTop = el.scrollHeight));
          return false;
        },
        { timeout: 15000 },
      )
      .toBe(true);
    await deep.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(deep).toBeInViewport();
    const y = await deep.evaluate((el) => el.getBoundingClientRect().top);
    await prepare(32);
    await prepare(41);
    await expect(pill).toHaveText("2 new Essences", { timeout: 14000 });
    const unchanged = () =>
      expect
        .poll(() =>
          deep.evaluate(
            (el, h) => Math.abs(el.getBoundingClientRect().top - h),
            y,
          ),
        )
        .toBeLessThan(2);
    await unchanged();
    await pill.click();
    await atTop();
    for (const [i, n] of [41, 32].entries()) {
      await expect(rows.nth(i)).toContainText("Field bulletin " + n);
      await expect(rows.nth(i).locator(".inbox-essence")).toContainText(
        draft.point.text,
      );
      await expect(rows.nth(i).locator(".fresh-line")).toBeInViewport();
    }
    await expect(pill).toHaveCount(0);
    await prepare(33);
    await expect(pill).toHaveText("1 new Essence", { timeout: 14000 });
    await back.click();
    await unchanged();
    await expect(pill).toBeInViewport();
    await pill.click();
    await atTop();
    await expect(rows.first()).toContainText("Field bulletin 33");
    await expect(pill).toHaveCount(0);
  } finally {
    await site.close();
  }
});
