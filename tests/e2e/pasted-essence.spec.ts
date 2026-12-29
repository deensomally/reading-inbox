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

test("a pasted Essence fills the missing feed entry after confirmation and stays offline", async ({
  page,
}) => {
  const model = localFixture();
  const point = model.data.point.text;
  model.data.point.via = [1];
  model.data.point.text = "Wind could have affected the readings at the inlet.";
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
      .poll(
        () =>
          db.db
            .prepare("select reason from essence_jobs where article_id=?")
            .get(a.id!)?.reason,
      )
      .toBe("invalid_summary");
    model.data.point = { text: point, via: [1, 2] };
    const before = model.calls.length;
    await pairPage(page, site, "default");
    const row = page.locator(".inbox-essence");
    await expect(row).toHaveCount(0);
    const headers = { authorization: "Bearer " + db.credential("local") };
    const api = "/api/browser/pasted-essence/";
    const current = db.article("local", String(a.id));
    const ref = { id: current.id, revision: current.revision };
    const { source } = await import("../ai/terra-fixture.ts");
    const payload = { ...ref, text: source.join("\n") };
    const preview = await site
      .backend()
      .app.inject({ url: api + "preview", headers, method: "POST", payload });
    expect(preview.statusCode).toBe(200);
    await expect(row).toHaveCount(0);
    const saved = await site.backend().app.inject({
      url: api + "save",
      headers,
      method: "POST",
      payload: { ...ref, token: preview.json().token },
    });
    expect(saved.json()).toEqual({ saved: true });
    expect(db.article("local", String(a.id)).paragraphs).toEqual([]);
    expect(
      db.db.prepare("select count(*) n from continuous_failures").get()?.n,
    ).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(row).toContainText("From pasted text", { timeout: 15000 });
    await expect(row).toContainText(model.data.point.text);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await site.stop();
    await site.start();
    await page.reload();
    await expect(row).toContainText(model.data.point.text);
    await page.context().setOffline(true);
    await page.reload();
    await expect(row).toContainText("From pasted text");
    await expect(row).toContainText(model.data.point.text);
    await expect(page.locator("body")).not.toContainText(
      "Wind could have affected the readings",
    );
    expect(model.calls.slice(before)).toEqual(["essence", "review"]);
  } finally {
    await site.close();
  }
});
