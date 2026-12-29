import { test, expect } from "@playwright/test";
import { ownerPreview } from "../owner/preview.ts";
import { pairPage } from "../owner/journey.ts";
import { rss } from "../feeds/publisher.ts";
import { localFixture } from "../ai/qwen-fixture.ts";
import { mailFixture, paragraphs } from "../ai/gmail-fixture.ts";
import { LocalQwen } from "../../service/local-qwen.ts";
import { GmailWorker } from "../../service/gmail-worker.ts";
import { qwenEngine } from "../../shared/summary.ts";
import { preparationDefaults } from "../../shared/preparation.ts";

test("a labelled newsletter fills an existing headline and reopens offline without its source", async ({
  page,
}) => {
  const model = localFixture(),
    mail = mailFixture();
  const site = await ownerPreview(false, "dist", undefined, false, {
    role: "home",
    tailnet: { host: "desk.example.ts.net", login: "reader@example.org" },
    transport: model.transport,
  });
  try {
    site.publisher.routes.set("/journal", {
      body: rss(
        "<item><guid>inlet</guid><title>Inlet report</title><link>/inlet</link></item>",
      ),
    });
    const db = site.catalog();
    const ai = new LocalQwen(db, model.transport);
    ai.configure("local", true, 0, qwenEngine);
    site.backend().replica!.preparation!.configure("local", {
      ...preparationDefaults,
      continuous: true,
    });
    await site.backend().poller.subscribe("local", site.testSource);
    await expect
      .poll(
        () =>
          db.db.prepare("SELECT count(*) n FROM continuous_failures").get()?.n,
      )
      .toBe(1);
    await new GmailWorker(db, "local", ai, mail.store, mail.transport).scan();
    await pairPage(page, site, "default");
    const row = page.locator(".inbox-essence");
    await expect(row).toContainText("From email", { timeout: 15000 });
    await expect(row).toContainText(model.data.point.text);
    await expect(
      page.getByRole("heading", { name: "Inlet report" }),
    ).toHaveCount(1);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await site.stop();
    await site.start();
    await page.reload();
    await expect(row).toContainText("From email");
    await page.context().setOffline(true);
    await page.reload();
    await expect(row).toContainText(model.data.point.text);
    await expect(page.locator("body")).not.toContainText(paragraphs[0]);
    expect(model.calls.filter((c) => c === "essence")).toHaveLength(1);
  } finally {
    await site.close();
  }
});
