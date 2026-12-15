import { openUpdatedInbox } from "./journey.ts";
import { setReadingDepths } from "../reading/depths.ts";
import { betaEngine } from "../../shared/summary.ts";
import { debianReview } from "../../shared/reviewed-article.ts";
import { expect, type Page } from "@playwright/test";
import { subscriptionUpgradePreview } from "./preview.ts";
import { addFeed, manage, pairPage } from "../owner/journey.ts";
import {
  fixtureFeed,
  fixtureTransport,
  groundedAnswer,
  recordedResponse,
  soundReview,
} from "../ai/terra-fixture.ts";

export async function verifyPrivateBeta(
  page: Page,
  forward?: (port: number, open: boolean) => void,
) {
  const site = await subscriptionUpgradePreview("milestone9");
  let finishDraft!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finishDraft = resolve;
  });
  const stub = fixtureTransport(async (w, n) => {
    const generating = w.text.format.name === "summary";
    if (generating && w.max_output_tokens === 2048) await waiting;
    const value = generating
      ? groundedAnswer(w)
      : { ...soundReview(w), workAtDepth: "uncertain" };
    const response = await recordedResponse(w, value, n).json();
    return new Response(
      'data: {"type":"response.in_progress"}\n\n' +
        "data: " +
        JSON.stringify({ type: "response.completed", response }) +
        "\n\n",
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  try {
    forward?.(site.port, true);
    site.publisher.routes.set("/journal", { body: fixtureFeed() });
    site.publisher.routes.set("/inlet", { status: 503 });
    await pairPage(page, site);
    await addFeed(page, site.testSource, "Field reports");
    await page.locator(".row-link").click();
    await expect(
      page.getByRole("region", { name: "Passage", exact: true }),
    ).toContainText("June Bell");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    await page.getByRole("radio", { name: "Dark", exact: true }).check();
    await page.getByRole("button", { name: "Close dialog" }).click();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.goto("about:blank");
    await site.publishCurrent(false, stub);
    await openUpdatedInbox(page, site.url);
    let dialog = await manage(page);
    await dialog.getByText("AI summary settings", { exact: true }).click();
    const paid = dialog.getByLabel("Enable paid AI generation");
    await expect(paid).not.toBeChecked();
    await expect(dialog).toContainText("1 older edition on demand");
    await paid.check();
    await dialog.getByLabel("Monthly limit (USD)").fill("0.25");
    const activate = dialog.getByRole("button", {
      name: "Activate paid personal beta",
    });
    await expect(activate).toBeDisabled();
    await dialog.getByLabel(/I approve paid OpenAI/).check();
    await activate.click();
    await expect(dialog).toContainText("Paid personal beta enabled.");
    await dialog.getByRole("button", { name: "Close dialog" }).click();

    await setReadingDepths(page);
    await page
      .getByRole("button", { name: "Actions for Inlet report" })
      .click();
    await page
      .getByRole("link", { name: "Read original of Inlet report" })
      .click();
    await expect(page.locator(".original-body")).toContainText(
      "harbour office",
    );
    await expect(
      page.getByRole("button", { name: "Saved", exact: true }),
    ).toBeVisible();
    expect(stub.wires).toHaveLength(0);
    await page.getByRole("button", { name: "Back to list" }).click();
    await page.locator(".row-link").click();
    const brief = page.getByRole("region", { name: "Brief", exact: true });
    await expect(brief).toContainText("AI summary · Personal beta");
    await expect(brief).toContainText("Wind is one possible explanation.");
    await expect(brief).toContainText("Summary of the available excerpt.");
    await expect(brief).toContainText("Source review was uncertain.");
    await brief.getByText("Supporting passages", { exact: true }).click();
    await expect(brief.locator("details[open]")).toContainText(
      "Two gauges at the inlet",
    );
    await page
      .getByRole("button", { name: "3 Understanding", exact: true })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: "Preparing Understanding" }),
    ).toBeVisible();
    await expect(page.locator(".verbatim")).toContainText("June Bell");
    await expect(page.locator(".summary-text")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Read original", exact: true })
      .click();
    await expect(page.locator(".original-body")).toContainText(
      "harbour office",
    );
    await page
      .getByRole("button", { name: "3 Understanding", exact: true })
      .click();
    finishDraft();
    await expect(page.locator(".summary-text")).toContainText(
      "Wind may help explain",
    );
    expect(stub.wires).toHaveLength(4);
    await page.goto("about:blank");
    site.rollover();
    site.publisher.routes.set("/journal", {
      body: fixtureFeed("Morning report")
        .replaceAll("inlet</guid>", "morning</guid>")
        .replace("/inlet</link>", "/morning</link>"),
    });
    await expect.poll(() => stub.wires.length, { timeout: 18000 }).toBe(6);
    await page.goto(site.url + "/#/subscriptions/inbox");
    await expect(
      page.locator(".row-link").filter({ hasText: "Morning report" }),
    ).toContainText(
      "Two inlet gauges indicated higher water on Monday, pending instrument checks.",
      { timeout: 15000 },
    );
    dialog = await manage(page);
    await dialog.getByText("AI summary settings", { exact: true }).click();
    await dialog.getByLabel("Enable paid AI generation").uncheck();
    await dialog.getByRole("button", { name: "Save summary settings" }).click();
    await expect(dialog).toContainText("Paid generation is off.");
    await dialog.getByRole("button", { name: "Close dialog" }).click();
    await page
      .locator(".row-link")
      .filter({ hasText: "Morning report" })
      .click();
    await expect(
      page.getByText("Summary unavailable", { exact: true }),
    ).toBeVisible();
    await expect(page.locator(".verbatim")).toContainText("June Bell");
    await page.getByRole("button", { name: "Back to list" }).click();
    await page.locator(".row-link").filter({ hasText: "Inlet report" }).click();
    await expect(brief).toContainText("Wind is one possible explanation.");
    await page.context().setOffline(true);
    await page.reload();
    await expect(brief).toContainText("AI summary · Personal beta");
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
    await page
      .getByRole("button", { name: "3 Understanding", exact: true })
      .click();
    await expect(page.locator(".summary-text")).toContainText(
      "Wind may help explain",
    );
    await page.getByRole("button", { name: "Back to list" }).click();
    await expect(
      page.locator(".row-link").filter({ hasText: "Morning report" }),
    ).toContainText(
      "Two inlet gauges indicated higher water on Monday, pending instrument checks.",
    );
    expect(stub.wires).toHaveLength(6);
    await page.context().setOffline(false);
    await addFeed(page, debianReview.feed, "Bits from Debian");
    await page
      .locator(".row-link")
      .filter({ hasText: debianReview.title })
      .click();
    await expect(
      page.getByRole("heading", { name: "Essence", exact: true }),
    ).toBeVisible();
    const depths = page
      .getByRole("navigation", { name: "Reading depth" })
      .getByRole("button");
    await expect(depths).toHaveText(["1Essence", "2Original"]);
    await expect(page).toHaveURL(/\/essence$/);
    const more = page.getByRole("button", { name: "More detail", exact: true });
    await more.click();
    await expect(brief.getByText("Summary unavailable")).toBeVisible();
    await expect(page).toHaveURL(/\/brief\/detail$/);
    const request = page.waitForRequest(
      (r) =>
        r.url().endsWith("/summary") &&
        r.postDataJSON()?.depth === "understanding",
    );
    await more.click();
    expect((await request).postDataJSON()).toMatchObject({
      depth: "understanding",
      moreDetail: true,
    });
    const deeper = page.getByRole("region", {
      name: "Understanding",
      exact: true,
    });
    await expect(deeper).toContainText("Paid AI is off");
    await expect(page).toHaveURL(/\/understanding\/detail$/);
    await page.reload();
    await expect(deeper).toContainText("Paid AI is off");
    await page.getByRole("button", { name: "Back to list" }).click();
    await page
      .locator(".row-link")
      .filter({ hasText: debianReview.title })
      .click();
    await expect(depths).toHaveText(["1Essence", "2Original"]);
    expect(stub.wires).toHaveLength(6);
    // Recreate a reviewed pre-refinement depth in this disposable paired profile.
    await page.evaluate(
      async ({ engine, text, title }) => {
        const name = (await indexedDB.databases()).find(
          (d) =>
            d.name?.startsWith("reading-box-subscriptions-") &&
            !d.name.endsWith("-unpaired"),
        )!.name!;
        await new Promise<void>((resolve, reject) => {
          const open = indexedDB.open(name);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result,
              tx = db.transaction(["articles", "summaries"], "readwrite");
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
            const articles = tx.objectStore("articles").getAll();
            articles.onsuccess = () => {
              const a = articles.result.find((a) => a.title === title);
              const summary = {
                engine,
                revision: a.bodyHash,
                coverage: a.coverage,
                depth: "brief",
                paragraphs: [text],
                evidence: [[1]],
              };
              tx.objectStore("summaries").put({
                key: JSON.stringify(["last-summary", a.id, "brief"]),
                articleId: a.id,
                summary,
                paragraphs: [text],
              });
            };
          };
        });
      },
      {
        engine: betaEngine,
        text: "The Debian project elected Sruthi Chandran.",
        title: debianReview.title,
      },
    );
    await page.reload();
    await page.getByText("Previously cached depths", { exact: true }).click();
    await page.getByRole("button", { name: "Read cached Brief" }).click();
    await expect(page.locator(".summary-text")).toContainText(
      "The Debian project elected Sruthi Chandran.",
    );
    await page.context().setOffline(true);
    await page.reload();
    await expect(page.locator(".summary-text")).toContainText(
      "The Debian project elected Sruthi Chandran.",
    );
    await page
      .getByRole("button", { name: "Read original", exact: true })
      .click();
    await expect(page.locator(".original-body")).toContainText(
      "April 20, 2027",
    );
    expect(stub.wires).toHaveLength(6);
  } finally {
    finishDraft();
    await page.context().setOffline(false);
    forward?.(site.port, false);
    await site.close();
  }
}
