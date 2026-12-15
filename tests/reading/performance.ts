import { expect, type Page } from "@playwright/test";
import { seed } from "../search/journey.ts";
import { subscriptionUpgradePreview } from "../upgrade/preview.ts";
const rows = (page: Page) => page.locator(".row-link");
async function memory(page: Page) {
  const nodes = await page.evaluate(() => ({
    rows: document.querySelectorAll(".row-link").length,
    nodes: document.getElementsByTagName("*").length,
  }));
  // Optional on Android. GC is outside all timed regions. The JS heap
  // excludes the browser's native DOM, graphics buffers and database files.
  try {
    const client = await page.context().newCDPSession(page);
    try {
      await client.send("HeapProfiler.collectGarbage");
      const { usedSize } = await client.send("Runtime.getHeapUsage");
      return { ...nodes, heapMiB: Math.round(usedSize / 104857.6) / 10 };
    } finally {
      await client.detach();
    }
  } catch {
    return { ...nodes, heapMiB: null };
  }
}
async function frames(page: Page, n: number, step: number) {
  return page.locator(".list-scroll").evaluate(
    async (pane, { n, step }) => {
      const times: number[] = [];
      const start = pane.scrollTop;
      for (let i = 0; i <= n; i++) {
        times.push(
          await new Promise<number>((done) => requestAnimationFrame(done)),
        );
        if (i < n) pane.scrollTop += step;
      }
      const timesMs = times
        .slice(1)
        .map((t, i) => +(t - times[i]).toFixed(1))
        .sort((a, b) => a - b);
      return {
        n,
        pixels: pane.scrollTop - start,
        p50: timesMs[Math.ceil(n * 0.5) - 1],
        p95: timesMs[Math.ceil(n * 0.95) - 1],
        max: timesMs.at(-1),
        over25: timesMs.filter((t) => t > 25).length,
        over50: timesMs.filter((t) => t > 50).length,
        missed60Hz: timesMs.reduce(
          (sum, t) => sum + Math.max(0, Math.round(t / (1000 / 60)) - 1),
          0,
        ),
      };
    },
    { n, step },
  );
}
async function warm(page: Page, revised: boolean) {
  await expect(rows(page)).toHaveCount(40);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  if (revised)
    await page.getByRole("button", { name: "Search and filter" }).click();
  await expect(page.locator(".count")).toHaveText("9000");
  const input = page.getByRole("searchbox");
  const search = await input.evaluate(async (el) => {
    const samples: number[] = [];
    const count = document.querySelector(".count")!;
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    for (const term of [
      "d",
      "di",
      "dis",
      "dispatch",
      "watershed",
      "watershed marker09",
      "marker09999",
      "zzmissing",
    ]) {
      const done = new Promise<void>((resolve) => {
        const o = new MutationObserver(() => {
          if (!count.getAttribute("aria-label")?.endsWith(" for " + term))
            return;
          o.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
        o.observe(count, { attributes: true, childList: true, subtree: true });
      });
      const start = performance.now();
      set.call(el, term);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      await done;
      samples.push(Math.round(performance.now() - start));
    }
    samples.sort((a, b) => a - b);
    return { n: samples.length, p50: samples[3], p95: samples[7] };
  });
  await input.fill("");
  await expect(page.locator(".count")).toHaveText("9000");
  if (revised) await page.getByRole("button", { name: "Close search" }).click();
  const more = page.getByRole("button", { name: "Show more articles" });
  await more.evaluate((el) => (el as HTMLButtonElement).click());
  await expect(rows(page)).toHaveCount(80);
  await expect(page.locator(".inbox-essence").first()).toBeVisible();
  const pane = page.locator(".list-scroll");
  await pane.evaluate((el) => {
    el.scrollTop = 0;
  });
  const initial = await memory(page);
  // 60 Hz is a reference for long frames, not a claim about the panel.
  const scroll = await frames(page, 180, 32);
  expect(scroll.pixels).toBeGreaterThan(5000);
  let drift = 0;
  for (let n = 120; n <= 320; n += 40) {
    // Only probe a visible headline. A big synthetic scrollbar jump may
    // otherwise try to measure an offscreen row in the preceding block.
    if (revised)
      await page.waitForFunction(() => {
        const tail = document.querySelectorAll("[data-block]");
        const entries = [
          ...tail[tail.length - 1].querySelectorAll(".row-link"),
        ];
        return (
          entries.length === 20 &&
          entries.every(
            (link) =>
              Number(link.id.slice(-5)) % 3 !== 0 ||
              link.querySelector(".inbox-essence"),
          )
        );
      });
    const mark = await pane.evaluate((el) => {
      el.scrollTop = el.scrollHeight - el.clientHeight - 100;
      const bounds = el.getBoundingClientRect();
      const link = [...el.querySelectorAll(".row-link")]
        .reverse()
        .find((link) => {
          const r = link.getBoundingClientRect();
          return r.top >= bounds.top && r.top < bounds.bottom;
        });
      if (!link) throw Error("No visible entry at the loaded edge");
      return { id: link.id, y: link.getBoundingClientRect().y };
    });
    if (!revised) {
      await more.evaluate((el) => (el as HTMLButtonElement).click());
      await expect(rows(page)).toHaveCount(n);
    } else {
      await expect(page.locator("[data-block]")).toHaveCount(n / 20, {
        timeout: 15000,
      });
    }
    const y = await page.evaluate(async (id) => {
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
      return document.getElementById(id)?.getBoundingClientRect().y;
    }, mark.id);
    if (y === undefined)
      throw Error("A visible article disappeared during loading");
    drift = Math.max(drift, Math.abs(mark.y - y));
  }
  if (revised)
    expect(drift, "loading moved an established article").toBeLessThan(2);
  if (revised)
    await expect.poll(() => rows(page).count()).toBeLessThanOrEqual(120);
  const extended = await memory(page);
  // A second pass measures traversal of multiple block boundaries while
  // hundreds of results are available, independently of initial paging.
  const deepScroll = await frames(page, 180, -40);
  expect(deepScroll.pixels).toBeLessThan(-6000);
  const ready = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  const label = revised ? "candidate" : "f36bfbd";
  console.log(
    "READING_FEED_BENCHMARK",
    JSON.stringify({
      label,
      ...ready,
      search,
      scroll,
      deepScroll,
      initial,
      extended,
      loadDriftPx: drift,
    }),
  );
}
export async function compareFeeds(
  page: Page,
  forward?: (port: number, enable: boolean) => unknown,
) {
  page.setDefaultTimeout(20000);
  const site = await subscriptionUpgradePreview("hybrid");
  try {
    forward?.(site.port, true);
    const url = site.url + "/#/subscriptions/inbox";
    await page.goto(url);
    await expect(page.getByRole("searchbox")).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.goto(site.url + "/#/inbox");
    await expect(rows(page)).toHaveCount(8);
    await seed(page, true);
    await page.goto(url);
    await expect(page.locator(".count")).toHaveText("9000", {
      timeout: 160000,
    });
    // Reopen both shells against the very same warm native IndexedDB index.
    await page.reload();
    await warm(page, false);
    await page.goto("about:blank");
    await site.publishCurrent();
    await page.goto(site.url + "/api/open.html");
    await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible({
      timeout: 30000,
    });
    await page.reload();
    await warm(page, true);
  } finally {
    forward?.(site.port, false);
    await site.close();
  }
}
