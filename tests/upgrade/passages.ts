import { openUpdatedInbox } from "./journey.ts";
import { expect, type Page } from "@playwright/test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { ownerPreview } from "../owner/preview.ts";
import { addFeed, manage, pairPage } from "../owner/journey.ts";
import { rss } from "../feeds/publisher.ts";

async function cachedSummaryCount(page: Page) {
  return page.evaluate(async () => {
    const databases = await indexedDB.databases();
    const name = databases.find(
      (d) =>
        d.name?.startsWith("reading-box-subscriptions-") &&
        d.name !== "reading-box-subscriptions-unpaired",
    )?.name;
    if (!name) throw Error("Missing paired library");
    return new Promise<number>((done, fail) => {
      const open = indexedDB.open(name);
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const count = db
          .transaction("summaries")
          .objectStore("summaries")
          .count();
        count.onerror = () => fail(count.error);
        count.onsuccess = () => {
          db.close();
          done(count.result);
        };
      };
    });
  });
}

export async function verifyPassageUpgrade(
  page: Page,
  forward?: (port: number, enable: boolean) => void,
) {
  const dir = await mkdtemp(join(tmpdir(), "reading-box-passages-"));
  const active = join(dir, "active"),
    release = join(dir, "passages");
  try {
    await cp(resolve("dist"), active, { recursive: true });
    await build({
      mode: "passages",
      logLevel: "error",
      build: { outDir: release },
    });
    const site = await ownerPreview(false, active);
    try {
      forward?.(site.port, true);
      const quote =
        "The harbour recorded two tide readings. However, the higher reading is provisional.";
      // Prepare a delivered issue before upgrading. A first subscription
      // snapshot must stay historical even in the simulated service.
      site.publisher.routes.set("/journal", { body: rss("") });
      await pairPage(page, site);
      await addFeed(page, site.testSource, "Field reports");
      await expect(page.locator(".row-link")).toHaveCount(0);
      await site.deliverJournal(
        rss(
          "<item><guid>harbour</guid><title>Harbour observations</title><link>/harbour</link><author>June Bell</author><description>" +
            quote +
            "</description></item>",
        ),
      );
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(page.locator(".row-link")).toContainText(
        "Harbour observations",
      );
      await expect(page.locator(".inbox-essence")).toHaveText(
        "Simulated · Excerpt summary · The harbour recorded two tide readings, but the higher reading is provisional.",
      );
      await page.locator(".row-link").click();
      await expect(page.locator(".summary-text")).toBeVisible();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      const summaries = await cachedSummaryCount(page);
      expect(summaries).toBeGreaterThan(0);
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await page.goto("about:blank");

      await cp(release, active, { recursive: true });
      await site.upgradeService(false, true);
      const calls: string[] = [];
      page.on("request", (req) => {
        if (/\/(?:summary|inbox-essences)$/.test(req.url()))
          calls.push(req.url());
      });
      await openUpdatedInbox(page, site.url);
      const inbox = page.locator(".row-link");
      await expect(inbox).toContainText("Harbour observations");
      await expect(inbox).not.toContainText("Verbatim passage");
      await expect(inbox.locator(".inbox-essence")).toHaveCount(0);
      await expect(inbox).not.toContainText(quote);
      await expect(inbox).not.toContainText("June Bell");
      const dialog = await manage(page);
      await expect(
        dialog.getByText("Reading mode · Publisher passages and Original"),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Close dialog" }).click();
      await inbox.click();
      await expect(
        page
          .getByRole("navigation", { name: "Publisher reading options" })
          .getByRole("button"),
      ).toHaveCount(2);
      const passage = page.getByRole("region", {
        name: "Passage",
        exact: true,
      });
      await expect(passage.locator("blockquote")).toHaveText(quote);
      await expect(passage.locator("figure a")).toHaveAttribute(
        "href",
        new URL("/harbour", site.testSource).href,
      );
      await expect(passage).toContainText("Passage 1");
      await expect(passage).toContainText("June Bell");
      await expect(passage).toContainText("Verbatim passage");
      await expect(
        page.getByRole("button", { name: "Saved", exact: true }),
      ).toBeVisible();

      await page.context().setOffline(true);
      await page.reload();
      await expect(passage.locator("blockquote")).toHaveText(quote);
      await page
        .getByRole("button", { name: "Read original", exact: true })
        .click();
      await expect(page.locator(".original-body")).toContainText(quote);
      await page.getByRole("button", { name: "Back to list" }).click();
      await expect(inbox).not.toContainText("Verbatim passage");
      await expect(inbox.locator(".inbox-essence")).toHaveCount(0);
      expect(await cachedSummaryCount(page)).toBe(summaries);
      expect(calls).toEqual([]);
      await page.context().setOffline(false);
      await page.goto(site.url + "/#/inbox");
      await expect(page.locator(".row-link").first()).toContainText("Essence");
    } finally {
      forward?.(site.port, false);
      await site.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
