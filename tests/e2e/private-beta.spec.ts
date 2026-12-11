import { PrivateBeta } from "../../service/private-beta.ts";
import {
  lead,
  rejectedUnderstanding,
  unverifiedFeed,
} from "../ai/retained-fixture.ts";
import { fixtureTransport } from "../ai/terra-fixture.ts";
import { ownerPreview } from "../owner/preview.ts";
import { addFeed, pairPage } from "../owner/journey.ts";
import { expect, test } from "@playwright/test";
import { verifyPrivateBeta } from "../upgrade/private-beta";
test("upgrades the passage release to the opt-in personal AI beta and reads its grounded depths offline", async ({
  page,
}) => {
  test.setTimeout(150000);
  await verifyPrivateBeta(page);
});

test("personal AI beta reopens reviewed unverified Understanding after restart and offline", async ({
  page,
}) => {
  const site = await ownerPreview();
  const previous = process.env.READING_BOX_AI_CAP_CENTS;
  process.env.READING_BOX_AI_CAP_CENTS = "25";
  const stub = fixtureTransport();
  try {
    site.publisher.routes.set("/journal", { body: unverifiedFeed });
    site.publisher.routes.set("/inlet", { status: 503 });
    await site.upgradeService(false, false, { ...stub, key: () => undefined });
    await pairPage(page, site);
    await addFeed(page, site.testSource, "Field reports");
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.goto("about:blank");
    const db = site.catalog();
    const { generation, held } = await rejectedUnderstanding(db);
    const beta = new PrivateBeta(db, stub);
    const plan = beta.reviewPlan("local", generation, held);
    expect(
      (await beta.reviewRetained("local", generation, held, plan.fingerprint))
        .verdict,
    ).toBe("supported");
    await site.stop();
    await site.start();
    await page.goto(site.url + "/#/subscriptions/inbox");
    await page.locator(".row-link").click();
    await expect(
      page.getByRole("region", { name: "Brief", exact: true }),
    ).toContainText("Wind is one possible explanation.");
    await page
      .getByRole("button", { name: "More detail", exact: true })
      .click();
    const deeper = page.getByRole("region", {
      name: "Understanding",
      exact: true,
    });
    const check = async () => {
      await expect(deeper).toContainText(lead);
      await expect(deeper).toContainText("Source completeness is unverified.");
      await expect(deeper).not.toContainText("Source review was uncertain.");
      await deeper.getByText("Supporting passages", { exact: true }).click();
      await expect(deeper.locator("details[open]")).toContainText(
        "not yet checked the instruments",
      );
    };
    await check();
    await site.stop();
    await page.context().setOffline(true);
    await page.reload();
    await check();
    expect(stub.wires.map((w) => w.text.format.name)).toEqual([
      "source_review",
    ]);
  } finally {
    if (previous === undefined) delete process.env.READING_BOX_AI_CAP_CENTS;
    else process.env.READING_BOX_AI_CAP_CENTS = previous;
    await page.context().setOffline(false);
    await site.close();
  }
});
