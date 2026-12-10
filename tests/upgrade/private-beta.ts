import { expect, type Page } from "@playwright/test";
import { subscriptionUpgradePreview } from "./preview.ts";
import { addFeed, manage, pairPage } from "../owner/journey.ts";
import {
  fixtureFeed,
  fixtureTransport,
  groundedAnswer,
  soundReview,
} from "../ai/terra-fixture.ts";

export async function verifyPrivateBeta(
  page: Page,
  forward?: (port: number, open: boolean) => void,
) {
  const site = await subscriptionUpgradePreview("milestone9");
  const stub = fixtureTransport((w) =>
    w.text.format.name === "summary"
      ? groundedAnswer(w)
      : { ...soundReview(w), workAtDepth: "uncertain" },
  );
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
    await page.goto(site.url + "/api/open.html");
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
    ).toContainText("AI Essence · Personal beta", { timeout: 15000 });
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
    ).toContainText("AI Essence · Personal beta");
    expect(stub.wires).toHaveLength(6);
  } finally {
    await page.context().setOffline(false);
    forward?.(site.port, false);
    await site.close();
  }
}
