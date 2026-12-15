import { rss } from "../feeds/publisher.ts";
import { setReadingDepths } from "../reading/depths.ts";
import { test, expect } from "@playwright/test";
import { ownerPreview } from "../owner/preview.ts";
import { addFeed, manage, pairPage } from "../owner/journey.ts";
import { localFixture, draft } from "../ai/qwen-fixture.ts";
import { fixtureFeed, source } from "../ai/terra-fixture.ts";

test("local Qwen personal AI beta previews only Essence and reopens on-demand readings with exact passages offline", async ({
  page,
}) => {
  const site = await ownerPreview();
  const fixture = localFixture();
  try {
    site.publisher.routes.set("/journal", { body: rss("") });
    site.publisher.routes.set("/inlet", { status: 503 });
    await site.upgradeService(false, false, undefined, fixture);
    await pairPage(page, site);
    const dialog = await manage(page);
    await dialog.getByText("AI summary settings", { exact: true }).click();
    await expect(dialog.getByText("Local generation is paused.")).toBeVisible();
    await expect(dialog.getByText("Enable paid AI generation")).toHaveCount(0);
    await dialog.getByLabel("Enable local summaries").check();
    await dialog.getByRole("button", { name: "Save local settings" }).click();
    await expect(dialog.getByText("Local generation is on.")).toBeVisible();
    await dialog.getByRole("button", { name: "Close dialog" }).click();
    await setReadingDepths(page);
    await addFeed(page, site.testSource, "Field reports");
    expect(fixture.calls).toEqual([]);
    await site.deliverJournal(fixtureFeed());
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.locator(".inbox-essence")).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator(".inbox-essence")).not.toContainText(
      /AI Essence|Local Qwen/,
    );
    await expect(page.locator(".inbox-essence")).toContainText(
      draft.point.text,
    );
    await expect(page.locator(".inbox-essence")).not.toContainText(
      "Private editorial",
    );
    expect(fixture.calls).toEqual(["essence", "review"]);
    await page.locator(".row-link").click();
    await expect(page.getByText(/Qwen checked its own summary/)).toBeVisible();
    await expect(page.locator("#stage-source")).toHaveText(
      "AI summary · Local Qwen",
    );
    await expect(page.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    expect(fixture.calls).toEqual(["essence", "review", "brief", "review"]);
    await page
      .getByRole("button", { name: "3 Understanding", exact: true })
      .click();
    const deeper = page.getByRole("region", {
      name: "Understanding",
      exact: true,
    });
    await expect(deeper).toContainText(draft.explanation.text);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await site.stop();
    await site.start();
    await page.reload();
    await expect(deeper).toContainText(draft.explanation.text);
    await page.context().setOffline(true);
    await page.reload();
    await expect(deeper).toContainText(draft.explanation.text);
    await deeper.getByText("Supporting passages", { exact: true }).click();
    for (const line of source)
      await expect(deeper.locator("details[open]")).toContainText(line);
    for (const [name, line] of [
      ["2 Brief", draft.meaning.text],
      ["1 Essence", draft.point.text],
    ]) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(page.locator(".summary-text")).toContainText(line);
      await expect(page.locator("#stage-source")).toHaveText(
        "AI summary · Local Qwen",
      );
    }
    expect(fixture.calls).toEqual([
      "essence",
      "review",
      "brief",
      "review",
      "understanding",
      "review",
    ]);
  } finally {
    await page.context().setOffline(false);
    await site.close();
  }
});
