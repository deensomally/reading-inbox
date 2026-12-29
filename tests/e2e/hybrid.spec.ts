import { setReadingDepths } from "../reading/depths.ts";
import { test, expect } from "@playwright/test";
import { chooseOneFeed, machines, verifyPixel } from "../owner/hybrid.ts";
import { manage, menu, pairPage } from "../owner/journey.ts";
import { draft } from "../ai/qwen-fixture.ts";
import { LocalQwen } from "../../service/local-qwen.ts";
import { qwenEngine } from "../../shared/summary.ts";

test("Pixel reader reopens the personal AI beta offline and shares changes with both installations", async ({
  page,
}) => {
  test.setTimeout(90000);
  await verifyPixel(page);
});
test("laptop uses loopback Qwen with no internet, then returns a cached depth to home", async ({
  page,
}) => {
  test.setTimeout(90000);
  const m = await machines();
  try {
    m.connect(false);
    new LocalQwen(m.laptop.catalog(), m.laptopModel.transport).configure(
      "local",
      true,
      0,
      qwenEngine,
    );
    await pairPage(page, m.laptop);
    const dialog = await manage(page);
    await expect(dialog).toContainText("Local Reading Box · Laptop");
    await dialog.getByRole("button", { name: "Close dialog" }).click();
    await setReadingDepths(page);
    // The laptop retains loopback access when Windows reports no internet.
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "localhost"
        ? route.continue()
        : route.abort(),
    );
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { get: () => false });
      window.dispatchEvent(new Event("offline"));
    });
    await page.locator(".row-link").click();
    await expect(page.locator(".summary-text")).toContainText(
      draft.meaning.text,
    );
    expect(m.laptopModel.calls).toEqual([]);
    await page
      .getByRole("button", { name: "Understanding", exact: true })
      .click();
    await expect(page.locator(".summary-text")).toContainText(
      draft.explanation.text,
    );
    expect(m.laptopModel.calls).toEqual(["understanding", "review"]);
    m.connect(true);
    await m.rep.sync();
    const a = m.home.catalog().article("local", m.id);
    const summary = await new LocalQwen(
      m.home.catalog(),
      m.homeModel.transport,
    ).request("local", m.id, a.revision, "understanding", false, "cached");
    expect(summary.evidence).toHaveLength(3);
    expect(m.homeModel.calls).toEqual(["brief", "review"]);
  } finally {
    await m.close();
  }
});

test("One feed on a paired laptop persists without changing home settings", async ({
  page,
}) => {
  const m = await machines();
  try {
    const home = m.home.backend().replica!.preparation!;
    const before = home.hint("local");
    await pairPage(page, m.laptop, "default");
    await expect(
      page.getByRole("button", { name: "Essences", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await chooseOneFeed(page);
    await page.goto("about:blank");
    await page.goto(m.laptop.url + "/#/subscriptions/inbox");
    await expect(page.locator(".row-link")).toHaveCount(1);
    await expect(page.locator(".feed-modes, .feed-tools")).toHaveCount(0);
    await menu(page);
    await page.getByRole("button", { name: "Essence preparation" }).click();
    await expect(
      page.getByText(/These counts are for this laptop/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Use one feed and start preparation" }),
    ).toHaveCount(0);
    expect(home.hint("local")).toEqual(before);
    expect(m.laptopModel.calls).toEqual([]);
    expect(m.homeModel.calls).toEqual(["brief", "review"]);
  } finally {
    await m.close();
  }
});
