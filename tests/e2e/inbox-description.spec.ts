import { test, expect } from "@playwright/test";
import { ownerPreview } from "../owner/preview.ts";
import { pairPage } from "../owner/journey.ts";
import { rss } from "../feeds/publisher.ts";
import { localFixture } from "../ai/qwen-fixture.ts";
import { digest } from "../../service/types.ts";
import { LocalQwen } from "../../service/local-qwen.ts";
import { qwenEngine } from "../../shared/summary.ts";
import { preparationDefaults } from "../../shared/preparation.ts";
import type { DescriptionScope } from "../../service/description-inbox.ts";

test("selected inbox description is labelled online and offline without storing source passages", async ({
  page,
}) => {
  const model = localFixture();
  model.data.point.via = [1];
  const request: DescriptionScope = { feed: "", items: [] };
  const site = await ownerPreview(false, "dist", undefined, false, {
    role: "home",
    tailnet: { host: "desk.example.ts.net", login: "reader@example.org" },
    transport: model.transport,
    descriptionRequest: request,
  });
  try {
    const delivery = {
      body: rss(
        '<item><guid isPermaLink="false">test</guid><link>/inlet</link><title>Weather at the inlet</title><description>Wind could have affected the readings at the inlet.</description></item>',
      ),
      headers: { "cache-control": "no-store" },
    };
    site.publisher.routes.set("/journal", delivery);
    const db = site.catalog();
    new LocalQwen(db, model.transport).configure("local", true, 0, qwenEngine);
    site.backend().replica!.preparation!.configure("local", {
      ...preparationDefaults,
      continuous: true,
    });
    await site.backend().poller.subscribe("local", site.testSource);
    request.feed = db.find("local", site.testSource)!.id;
    const a = db.db.prepare("SELECT id,revision FROM articles").get()!;
    request.items.push({
      id: String(a.id),
      revision: String(a.revision),
      source: digest("test"),
    });
    site.rollover();
    site.publisher.routes.set("/journal", delivery);
    await site.backend().poller.refresh("local", request.feed);
    await expect
      .poll(() => model.calls)
      .toEqual(["essence", "review", "review"]);
    await pairPage(page, site, "default");
    const row = page.locator(".inbox-essence");
    await expect(row).toContainText("From feed description");
    await expect(row).toContainText(model.data.point.text);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await site.stop();
    await site.start();
    await page.reload();
    await expect(row).toContainText(model.data.point.text);
    await page.context().setOffline(true);
    await page.reload();
    await expect(row).toContainText("From feed description");
    await expect(row).toContainText(model.data.point.text);
    await expect(page.locator("body")).not.toContainText(
      "Wind could have affected the readings",
    );
    expect(model.calls).toHaveLength(3);
  } finally {
    await site.close();
  }
});
