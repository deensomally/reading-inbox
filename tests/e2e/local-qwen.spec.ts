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
  const gate = Promise.withResolvers<void>();
  const transport: typeof fetch = async (...args) => {
    const reply = await fixture.transport(...args);
    if (fixture.calls.at(-1) === "understanding") await gate.promise;
    return reply;
  };
  try {
    site.publisher.routes.set("/journal", { body: rss("") });
    site.publisher.routes.set("/inlet", { status: 503 });
    await site.upgradeService(false, false, undefined, { transport });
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
    await expect(
      page.getByText(/Local Qwen checked its own summary/),
    ).toBeVisible();
    await expect(page.locator("#stage-source")).toHaveText("AI summary");
    await expect(page.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    expect(fixture.calls).toEqual(["essence", "review", "brief", "review"]);
    await page
      .getByRole("button", { name: "Understanding", exact: true })
      .click();
    const deeper = page.getByRole("region", {
      name: "Understanding",
      exact: true,
    });
    // The verbatim loading passage also contains the explanation. Prove
    // that distinction before letting the draft proceed to source review.
    await expect(deeper.locator(".verbatim")).toContainText(
      draft.explanation.text,
    );
    await expect(deeper.locator(".summary-text")).toHaveCount(0);
    gate.resolve();
    async function reviewedUnderstanding() {
      await expect(deeper.locator(".summary-text > p:not(.notice)")).toHaveText(
        [
          draft.point.text + " " + draft.context.text,
          draft.example.text + " " + draft.explanation.text,
          draft.implication.text + " " + draft.qualification.text,
        ],
      );
      await expect(
        deeper.getByText("Supporting passages", { exact: true }),
      ).toBeVisible();
    }
    await reviewedUnderstanding();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await site.stop();
    await site.start();
    await page.reload();
    await reviewedUnderstanding();
    await page.context().setOffline(true);
    await page.reload();
    await reviewedUnderstanding();
    await deeper.getByText("Supporting passages", { exact: true }).click();
    for (const line of source)
      await expect(deeper.locator("details[open]")).toContainText(line);
    for (const [name, line] of [
      ["Brief", draft.meaning.text],
      ["Essence", draft.point.text],
    ]) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(page.locator(".summary-text")).toContainText(line);
      await expect(
        page.getByText("Local Qwen checked its own summary."),
      ).toBeVisible();
      await expect(page.locator("#stage-source")).toHaveText("AI summary");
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
    gate.resolve();
    await page.context().setOffline(false);
    await site.close();
  }
});

test("continuous home keeps a generated unverified Essence when review fails, including when opening Brief", async ({
  page,
}) => {
  const model = localFixture();
  const site = await ownerPreview(false, "dist", undefined, false, {
    role: "home",
    tailnet: { host: "desk.example.ts.net", login: "reader@example.org" },
    transport: model.transport,
  });
  try {
    site.publisher.routes.set("/journal", { body: fixtureFeed() });
    site.publisher.routes.set("/inlet", { status: 503 });
    model.data.review = {
      s1: "unsupported",
      s1_p1: "supported",
      s1_p2: "supported",
      overall: "unsupported",
    };
    const { LocalQwen } = await import("../../service/local-qwen.ts");
    const { qwenEngine } = await import("../../shared/summary.ts");
    const { preparationDefaults } = await import("../../shared/preparation.ts");
    new LocalQwen(site.catalog(), model.transport).configure(
      "local",
      true,
      0,
      qwenEngine,
    );
    site.backend().replica!.preparation!.configure("local", {
      ...preparationDefaults,
      continuous: true,
    });
    await site.backend().poller.subscribe("local", site.testSource);
    // The one bounded correction repeats the rejected text. Keep the first
    // draft and its warning without seeking a second vote on that wording.
    await expect
      .poll(() => model.calls)
      .toEqual(["essence", "review", "essence"]);
    await pairPage(page, site, "default");
    const row = page.locator(".inbox-essence");
    await expect(row).toContainText("Unverified");
    await expect(row).toContainText(draft.point.text);
    await expect(row).not.toContainText("Source extract");
    await page.locator(".row-link").click();
    await expect(
      page.getByText("Brief unavailable · Unverified Essence"),
    ).toBeVisible();
    await expect(page.locator(".verbatim")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Open Essence", exact: true })
      .click();
    await expect(page.locator(".summary-text")).toContainText(draft.point.text);
    await expect(page.locator(".summary-text")).toContainText(
      "Unverified Essence",
    );
    await expect(page.locator(".review-note")).toHaveCount(0);
    await expect(page.getByText("Referenced passages")).toBeVisible();
    expect(model.calls).toEqual([
      "essence",
      "review",
      "essence",
      "brief",
      "review",
    ]);
  } finally {
    await site.close();
  }
});
