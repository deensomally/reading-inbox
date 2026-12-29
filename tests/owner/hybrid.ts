import { expect, type Page } from "@playwright/test";
import { ownerPreview } from "./preview.ts";
import { depthSettings } from "../reading/depths.ts";
import { pairPage } from "./journey.ts";
import { localFixture, draft } from "../ai/qwen-fixture.ts";
import { fixtureFeed } from "../ai/terra-fixture.ts";
import { LocalQwen } from "../../service/local-qwen.ts";
import { qwenEngine } from "../../shared/summary.ts";
import { ReadingSync } from "../../service/reading-sync.ts";

const tailnet = { host: "desk.example.ts.net", login: "reader@example.org" };
export async function machines() {
  const homeModel = localFixture(),
    laptopModel = localFixture();
  const home = await ownerPreview(false, "dist", undefined, false, {
    role: "home",
    tailnet,
    transport: homeModel.transport,
  });
  let connected = true;
  const laptop = await ownerPreview(false, "dist", undefined, false, {
    role: "laptop",
    tailnet,
    transport: laptopModel.transport,
    async peerTransport(msg) {
      if (!connected) throw Error("Simulated outage");
      const res = await home.backend().app.inject({
        url: "/api/peer",
        method: "POST",
        headers: {
          host: tailnet.host,
          "x-forwarded-host": tailnet.host,
          "x-forwarded-proto": "https",
          "tailscale-user-login": tailnet.login,
        },
        payload: msg,
      });
      if (res.statusCode !== 200) throw Error(res.body);
      return res.json();
    },
  });
  const rep = laptop.backend().replica!;
  const close = async () => {
    await laptop.close();
    await home.close();
  };
  try {
    home.publisher.routes.set("/journal", { body: fixtureFeed() });
    home.publisher.routes.set("/inlet", { status: 503 });
    await home.backend().poller.subscribe("local", home.testSource);
    const id = home.catalog().articles("local", 1).items[0].id;
    const a = home.catalog().article("local", id);
    const ai = new LocalQwen(home.catalog(), homeModel.transport);
    ai.configure("local", true, 0, qwenEngine);
    await ai.request("local", id, a.revision, "brief");
    await rep.link.join(home.backend().replica!.link.offer().code);
    await rep.sync();
    expect(rep.status().issue).toBeUndefined();
    return {
      home,
      laptop,
      rep,
      id,
      homeModel,
      laptopModel,
      close,
      connect: (yes: boolean) => {
        connected = yes;
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
type Site = Awaited<ReturnType<typeof ownerPreview>>;
export function edits(site: Site) {
  const r = new ReadingSync(site.catalog());
  return r
    .exchange("local", { cursor: 0, updates: [] })
    .items.map((i) => i.edit);
}

export async function chooseOneFeed(page: Page) {
  const settings = await depthSettings(page);
  await page.getByLabel("Default feed").selectOption("single");
  await settings.close();
  await expect(page.locator(".feed-modes, .feed-tools")).toHaveCount(0);
  await expect(page.locator(".row-link")).toHaveCount(1);
}

// Android uses its usual adb loopback forward for an actual service worker.
// The independent Serve HTTPS/identity boundary is exercised in devices.spec.
export async function verifyPixel(
  page: Page,
  forward?: (port: number, open: boolean) => unknown,
) {
  const m = await machines();
  try {
    forward?.(m.home.port, true);
    await pairPage(page, m.home);
    await chooseOneFeed(page);
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.context().setOffline(true);
    await page.reload();
    await expect(page.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Saved", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Archive", exact: true })
      .last()
      .click();
    await expect(
      page.getByText("Moved to Archive", { exact: true }),
    ).toBeVisible();
    await page.context().setOffline(false);
    await expect
      .poll(() => edits(m.home), { timeout: 25000 })
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: "saved", value: true }),
          expect.objectContaining({ field: "archived", value: true }),
          expect.objectContaining({
            field: "progress",
            opened: true,
            deepest: "brief",
          }),
        ]),
      );
    await m.rep.sync();
    expect(edits(m.laptop)).toEqual(expect.arrayContaining(edits(m.home)));
    expect(m.homeModel.calls).toEqual(["brief", "review"]);
    expect(m.laptopModel.calls).toEqual([]);
  } finally {
    await page.context().setOffline(false);
    forward?.(m.home.port, false);
    await m.close();
  }
}
