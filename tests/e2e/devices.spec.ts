import { test, expect, type Page } from "@playwright/test";
import { request } from "node:http";
import { ownerPreview } from "../owner/preview.ts";
import { addFeed, manage, pairPage } from "../owner/journey.ts";
import { fixtureFeed } from "../ai/terra-fixture.ts";
import { rss } from "../feeds/publisher.ts";
import { setReadingDepths } from "../reading/depths.ts";
import { draft, localFixture } from "../ai/qwen-fixture.ts";

const tailnet = { host: "desk.private-lab.ts.net", login: "owner@example.com" };
const origin = "https://" + tailnet.host;

async function check(page: Page) {
  const dialog = await manage(page);
  const button = dialog.getByRole("button", { name: "Check for deliveries" });
  await button.click();
  await expect(button).toBeEnabled({ timeout: 15000 });
  await dialog.getByText("Private devices", { exact: true }).click();
  await expect(dialog).toContainText(
    "Reading changes synced with your home PC.",
  );
  await dialog.getByRole("button", { name: "Close dialog" }).click();
}

test("two paired browsers share the personal AI beta and sync offline edits over a simulated Serve origin", async ({
  page,
  browser,
}) => {
  test.setTimeout(100000);
  const fixture = localFixture();
  const site = await ownerPreview(false, "dist", undefined, false, {
    tailnet,
    transport: fixture.transport,
  });
  const second = await browser.newContext({ serviceWorkers: "block" });
  const laptop = await second.newPage();
  // Intercept the fictional HTTPS hostname in this isolated browser. Simulate
  // Serve at the TLS boundary only. Requests traverse the real preview proxy,
  // Fastify authentication and the same collector, with no tailnet or DNS.
  let offline = false;
  await second.route(origin + "/**", async (route) => {
    if (offline) return route.abort();
    const req = route.request();
    const url = new URL(req.url());
    const headers = await req.allHeaders();
    const body = req.postDataBuffer();
    const response = await new Promise<{
      status: number;
      headers: Record<string, string>;
      body: Buffer;
    }>((resolve, reject) => {
      const proxy = request(
        {
          hostname: "127.0.0.1",
          port: site.port,
          path: url.pathname + url.search,
          method: req.method(),
          headers: {
            ...headers,
            host: tailnet.host,
            "x-forwarded-host": tailnet.host,
            "x-forwarded-proto": "https",
            "tailscale-user-login": tailnet.login,
            "accept-encoding": "identity",
          },
        },
        (res) => {
          const pieces: Buffer[] = [];
          res.on("data", (chunk) => pieces.push(chunk));
          res.on("error", reject);
          res.on("end", () =>
            resolve({
              status: res.statusCode!,
              headers: Object.fromEntries(
                Object.entries(res.headers)
                  .filter(
                    ([k]) =>
                      ![
                        "transfer-encoding",
                        "connection",
                        "keep-alive",
                      ].includes(k),
                  )
                  .map(([k, v]) => [k, String(v)]),
              ),
              body: Buffer.concat(pieces),
            }),
          );
        },
      );
      proxy.on("error", reject);
      proxy.end(body ?? undefined);
    });
    await route.fulfill(response);
  });
  try {
    site.publisher.routes.set("/journal", { body: rss("") });
    site.publisher.routes.set("/inlet", { status: 503 });
    await pairPage(page, site);
    const setup = await manage(page);
    await setup.getByText("AI summary settings", { exact: true }).click();
    await setup.getByLabel("Enable local summaries").check();
    await setup.getByRole("button", { name: "Save local settings" }).click();
    await expect(setup.getByText("Local generation is on.")).toBeVisible();
    await setup.getByRole("button", { name: "Close dialog" }).click();
    await addFeed(page, site.testSource, "Field reports");
    expect(fixture.calls).toEqual([]);
    await site.deliverJournal(fixtureFeed());
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.locator(".inbox-essence")).toContainText(
      draft.point.text,
      { timeout: 20000 },
    );
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Back to list" }).click();
    await check(page);
    // Simulate an older, on-demand Essence. Only the edition-bound
    // cache survives, so the second inbox must perform a cache-only lookup.
    site
      .catalog()
      .db.prepare("UPDATE essence_jobs SET preview=NULL,due=?")
      .run(Number.MAX_SAFE_INTEGER);
    await laptop.goto(origin + "/#/subscriptions/inbox");
    await laptop.getByRole("button", { name: "Connect browser" }).click();
    await expect(laptop.getByRole("dialog")).toContainText("pair-laptop");
    await laptop
      .getByLabel("One-time pairing code")
      .fill(await site.code(true));
    await laptop
      .getByRole("dialog")
      .getByRole("button", { name: "Connect browser" })
      .click();
    await expect(laptop.locator(".row-link")).toHaveAccessibleName(/Saved/, {
      timeout: 15000,
    });
    await expect(laptop.locator(".row-link")).toContainText("Skimmed");
    await expect(laptop.locator(".inbox-essence")).toContainText(
      draft.point.text,
      { timeout: 15000 },
    );
    await laptop.locator(".row-link").click();
    await expect(laptop.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    await site.stop();
    offline = true;
    await second.setOffline(true);
    await laptop.getByRole("button", { name: "Essence", exact: true }).click();
    await expect(laptop.locator(".summary-text")).toContainText(
      draft.point.text,
    );
    await laptop.getByRole("button", { name: "Saved", exact: true }).click();
    await expect(
      laptop.getByRole("button", { name: "Save", exact: true }),
    ).toBeVisible();
    await laptop.getByRole("button", { name: "Back to list" }).click();
    await site.start();
    offline = false;
    await second.setOffline(false);
    await check(laptop);
    await check(page);
    await expect(page.locator(".row-link")).not.toHaveAccessibleName(/Saved/);
    await expect(page.locator(".row-link")).toContainText("Inlet report");
    await setReadingDepths(laptop, false, true);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator(".row-link")).toHaveAttribute("href", /essence$/);
    await setReadingDepths(page, true, false);
    await laptop.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(laptop.locator(".row-link")).toHaveAttribute("href", /brief$/);
    await laptop.locator(".row-link").click();
    await expect(laptop.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    await expect(laptop.locator(".depth-nav")).not.toContainText(
      "Understanding",
    );
    expect(fixture.calls).toEqual(["essence", "review", "brief", "review"]);
    expect(site.catalog().db.prepare("SELECT * FROM ai_usage").all()).toEqual(
      [],
    );
  } finally {
    await second.close();
    await site.close();
  }
});
