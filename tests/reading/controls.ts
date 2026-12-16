import { expect, type Locator, type Page } from "@playwright/test";
import { readingPreview } from "./fixture.ts";
import { pairPage } from "../owner/journey.ts";

// The same disposable installation is used by the review command. Exercise
// native taps on Android as well as desktop controls in the production reader.
export async function checkReadingControls(
  page: Page,
  touch: boolean,
  forward?: (port: number, enable: boolean) => void,
) {
  const site = await readingPreview("dist", true);
  const activate = (el: Locator) => (touch ? el.tap() : el.click());
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const rows = page.locator(".feed-entry");
  const settings = async () => {
    await activate(button("Open menu"));
    await activate(button("Application settings"));
    return page.getByLabel("Load more articles as I scroll");
  };
  const togglePaging = async (automatic: boolean) => {
    const input = await settings();
    await expect(input).toBeChecked({ checked: !automatic });
    // Mobile tap dispatch and the resulting click are separate events.
    // Exercise both the full label and the checkbox itself before reloading.
    await activate(
      automatic ? input : page.locator("label").filter({ has: input }),
    );
    await expect(input).toBeChecked({ checked: automatic });
    expect(
      await page.evaluate(() => localStorage.getItem("reading-box.load-more")),
    ).toBe(automatic ? "auto" : "manual");
    await activate(button("Close dialog"));
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  try {
    forward?.(site.port, true);
    await pairPage(page, site);
    await expect(rows).toHaveCount(40);
    await activate(button("Open menu"));
    await activate(button("Essence preparation"));
    await expect(page.getByRole("dialog")).toContainText("35 of 46 articles");
    await expect(
      page.getByLabel("Prepare older articles as I read"),
    ).not.toBeChecked();
    await activate(button("Close dialog"));
    await activate(rows.first().locator(".entry-actions"));
    await activate(button("Archive"));
    await expect(rows.first()).toContainText("reading the same book twice");
    await activate(button("Undo"));
    await expect(rows.first()).toContainText("uncovers a river");
    await togglePaging(false);
    await page.reload();
    await expect(rows).toHaveCount(40);
    await expect(await settings()).not.toBeChecked();
    await activate(button("Close dialog"));
    const more = button("Show more articles");
    await more.scrollIntoViewIfNeeded();
    await expect(page.locator(".feed-screen[data-away]")).toBeVisible();
    await activate(more);
    await expect(rows).toHaveCount(46);
    await expect(page.locator(".inbox-essence")).toHaveCount(35);
    await page.locator(".list-scroll").evaluate((el) => {
      el.scrollTop = 0;
    });
    await togglePaging(true);
    // Reload retains the pages already read. Switch collections to try
    // automatic loading again from a fresh first page.
    await page.reload();
    await expect(rows).toHaveCount(46);
    await activate(button("Open menu"));
    await activate(page.getByRole("link", { name: "Unread", exact: true }));
    await expect(rows).toHaveCount(40);
    await page.locator(".list-scroll").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(rows).toHaveCount(46);
    await expect(more).toHaveCount(0);
  } finally {
    forward?.(site.port, false);
    await site.close();
  }
}

export async function checkReadingDepths(
  page: Page,
  touch: boolean,
  forward?: (port: number, enable: boolean) => void,
) {
  const site = await readingPreview();
  const activate = (el: Locator) => (touch ? el.tap() : el.click());
  const rows = page.locator(".feed-entry");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const settings = async () => {
    await activate(button("Open menu"));
    await activate(button("Application settings"));
  };
  try {
    forward?.(site.port, true);
    await pairPage(page, site);
    await expect(rows.first()).toContainText("uncovers a river");
    const depths = page.getByRole("navigation", { name: "Reading depth" });
    const choice = (name: string) =>
      page.getByRole("checkbox", { name: "Enable " + name });
    const brief = choice("Brief"),
      understanding = choice("Understanding");
    await settings();
    await expect(brief).toBeChecked();
    await expect(understanding).not.toBeChecked();
    await activate(button("Close dialog"));
    for (const [b, u, names] of [
      [true, false, ["Essence", "Brief", "Original"]],
      [false, false, ["Essence", "Original"]],
      [false, true, ["Essence", "Understanding", "Original"]],
      [true, true, ["Essence", "Brief", "Understanding", "Original"]],
    ] as const) {
      await settings();
      for (const [el, enabled] of [
        [brief, b],
        [understanding, u],
      ] as const) {
        if ((await el.isChecked()) !== enabled) await activate(el);
        await expect(el).toBeChecked({ checked: enabled });
      }
      await expect(page.locator(".depth-settings [role=status]")).toContainText(
        "Shared with your paired readers",
      );
      await activate(button("Close dialog"));
      await activate(rows.first().locator(".row-link"));
      await expect(depths.getByRole("button")).toHaveText(
        names.map((name, i) => String(i + 1) + name),
      );
      await expect(page.locator("#stage-name")).toHaveText(
        b ? "Brief" : "Essence",
      );
      await expect(page.locator(".summary-text")).toContainText("Lark");
      if (u) {
        await activate(button("More detail"));
        await expect(page.locator("#stage-name")).toHaveText("Understanding");
        await expect(page.locator(".summary-text")).toContainText(
          "counting swifts",
        );
      }
      await expect(button("More detail")).toHaveCount(0);
      await activate(button("Read original"));
      await expect(page.locator(".original-body")).toContainText("footbridge");
      await activate(button("Back to list"));
    }
  } finally {
    forward?.(site.port, false);
    await site.close();
  }
}
