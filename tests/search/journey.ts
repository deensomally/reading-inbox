import { expect, type Page } from "@playwright/test";

// Seed primary records in a disposable, unpaired profile. The production reader
// builds the projection and token index on reopen, just as after a schema upgrade.
export async function seed(page: Page, varied = false) {
  await page.evaluate(async (mixed) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("reading-box-subscriptions-unpaired");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      for (let start = 0; start < 10000; start += 250) {
        const tx = db.transaction(
          ["articles", "states", "summaries", "indexProgress"],
          "readwrite",
        );
        for (let i = start; i < start + 250; i++) {
          const suffix = String(i).padStart(5, "0"),
            id = "rss-" + suffix;
          const date = new Date(Date.UTC(2026, 0, 1 + (i % 365))).toISOString();
          const missing = mixed && i % 11 === 0 && i % 3 !== 0;
          const body =
            "Field notes about local river conditions. ".repeat(
              mixed ? 1 + ((i * 7) % 31) : 12,
            ) +
            (i % 5 === 0 ? "Watershed survey " : "Coastal survey ") +
            "marker" +
            suffix;
          tx.objectStore("articles").put({
            id,
            library: "subscriptions",
            source: "rss",
            sourceKey: suffix,
            bodyHash: suffix,
            title:
              "Dispatch " +
              suffix +
              (!mixed
                ? ""
                : [
                    " · Returning to the river",
                    " · After the dry summer, a study of the impact of rebuilding the harbour on birds that nest by the riverbank",
                    " · The next crossing",
                    " · Can three small estuaries make room for nesting birds?",
                  ][i % 4]),
            ...(mixed && {
              publisher: "https://journal.example.org/read/" + suffix,
            }),
            publication: "Journal " + (i % 8 === 7 && i !== 7 ? 1 : i % 8),
            author: "Reporter " + (i % 17),
            topics: i % 3 ? ["Rivers"] : [],
            published: i % 4 ? date : undefined,
            received: date,
            coverage: missing
              ? "missing"
              : i % 3
                ? mixed && i % 5 === 0
                  ? "unverified"
                  : "complete"
                : "excerpt",
            permissions: {
              display: !missing,
              retain: !missing,
              copy: !missing,
              summarise: !missing,
            },
            blocks: missing ? [] : [{ kind: "paragraph", text: body }],
          });
          if (i % 3 === 0) {
            const paragraphs = [
              "The local survey describes conditions at crossing " +
                suffix +
                (mixed && i % 2
                  ? ", suggesting that seasonal rains may be masking a longer decline in the population of migratory birds along the northern shore."
                  : "."),
            ];
            tx.objectStore("summaries").put({
              key: JSON.stringify(["last-summary", id, "essence"]),
              articleId: id,
              paragraphs,
              summary: {
                depth: "essence",
                revision: suffix,
                engine: "benchmark",
                coverage: "excerpt",
                paragraphs,
                evidence: [[1]],
              },
            });
          }
          tx.objectStore("states").put({
            id,
            saved: i % 7 === 0,
            archived: i % 10 === 0,
            opened: i % 4 === 0,
          });
        }
        tx.objectStore("indexProgress").put({ id: "articleList" });
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        });
      }
    } finally {
      db.close();
    }
  }, varied);
}
export async function largeLibrary(page: Page, url: string, touch: boolean) {
  page.setDefaultTimeout(15000);
  await page.goto(url + "/#/subscriptions/inbox");
  await page.getByRole("button", { name: "Search and filter" }).click();
  await expect(page.getByRole("searchbox")).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.goto(url + "/#/inbox");
  await expect(page.locator(".row-link")).toHaveCount(8);
  await seed(page);
  await page.context().setOffline(true);
  try {
    await page.goto(url + "/#/subscriptions/inbox");
    await page
      .getByRole("button", { name: "Search and filter" })
      .click({ timeout: 150000 });
    await expect(page.locator(".count")).toHaveText("9000", {
      timeout: 150000,
    });
    const input = page.getByRole("searchbox");
    await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[type="search"]',
      )!;
      const count = document.querySelector(".count")!;
      input.addEventListener(
        "input",
        () => performance.mark("input:" + input.value),
        { capture: true },
      );
      new MutationObserver(() => {
        const key = input.value;
        if (
          count.getAttribute("aria-label") !==
          count.textContent +
            (count.textContent === "1" ? " match for " : " matches for ") +
            key
        )
          return;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            performance.measure("results:" + key, "input:" + key);
          }),
        );
      }).observe(count, { attributes: true, attributeFilter: ["aria-label"] });
    });
    // Include broad prefixes, a body-only prefix, a conjunction and individual
    // matches beyond page one. Timing starts in the browser on the input event.
    const samples: number[] = [];
    const byQuery: Record<string, number> = {};
    for (const [query, total] of [
      ["d", 10000],
      ["di", 10000],
      ["dis", 10000],
      ["disp", 10000],
      ["w", 2000],
      ["wa", 2000],
      ["water", 2000],
      ["watershed", 2000],
      ["watershed marker09", 200],
      ["marker09999", 1],
      ["nomatches", 0],
    ] as const) {
      await input.fill(query);
      await page.waitForFunction(
        (q) => performance.getEntriesByName("results:" + q).length > 0,
        query,
      );
      await expect(page.locator(".count")).toHaveText(String(total));
      samples.push(
        await page.evaluate(
          (q) => performance.getEntriesByName("results:" + q).at(-1)!.duration,
          query,
        ),
      );
      byQuery[query] = samples[samples.length - 1];
    }
    await expect(
      page.getByRole("heading", { name: "No matching articles" }),
    ).toBeVisible();
    await input.fill("dispatch");
    await expect(page.locator(".count")).toHaveText("10000");
    // In automatic mode, scrolling an unfocused button into view already
    // loads the next page. Focus the manual control first so a slower
    // compositor cannot move it 40 rows away while dispatching the tap.
    async function more(name: string) {
      const button = page.getByRole("button", { name, exact: true });
      await button.focus();
      await expect(button).toBeFocused();
      await expect(button).toBeInViewport();
      await expect(page.locator(".row-link")).toHaveCount(40);
      if (touch) await button.tap();
      else await button.click();
    }
    await more("Show more articles");
    await expect(page.locator(".row-link")).toHaveCount(80);
    await expect(page.locator(".inbox-essence").first()).toBeVisible();
    const scrolling = await page
      .locator(".list-scroll")
      .evaluate(async (pane) => {
        pane.scrollTop = 0;
        const times: number[] = [];
        for (let i = 0; i <= 60; i++) {
          times.push(
            await new Promise<number>((resolve) =>
              requestAnimationFrame(resolve),
            ),
          );
          pane.scrollTop += 36;
        }
        const frames = times
          .slice(1)
          .map((t, i) => t - times[i])
          .sort((a, b) => a - b);
        return {
          pixels: pane.scrollTop,
          frameP95: frames[Math.ceil(frames.length * 0.95) - 1],
          above50: frames.filter((n) => n > 50).length,
        };
      });
    expect(scrolling.pixels).toBeGreaterThan(1500);
    samples.sort((a, b) => a - b);
    console.log(
      "INBOX_BENCHMARK",
      JSON.stringify({
        platform: await page.evaluate(() => navigator.userAgent),
        articles: 10000,
        samples: samples.length,
        byQuery,
        inputP50: samples[Math.floor(samples.length / 2)],
        inputP95: samples[Math.ceil(0.95 * samples.length) - 1],
        ...scrolling,
      }),
    );
    const filters = page.getByRole("button", {
      name: "Filter and sort articles",
    });
    // One publication has 2,499 matches, its neighbour has 1,250 and
    // the last has a single match. All headings have independent pages.
    await filters.focus();
    await expect(filters).toBeInViewport();
    await filters.click();
    const grouping = page.getByRole("dialog");
    await grouping.getByLabel("Group by publication").check();
    await grouping.getByRole("button", { name: "Show 10000 articles" }).click();
    const group = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const first = group("Journal 0 1,250 articles");
    const big = group("Journal 1 2,499 articles");
    const next = group("Journal 2 1,250 articles");
    const last = group("Journal 7 1 article");
    await expect(page.locator(".publication-group")).toHaveCount(8);
    await expect(page.locator(".row-link")).toHaveCount(40);
    async function toggle(button: typeof first) {
      if (touch) await button.tap();
      else {
        await button.focus();
        await button.press("Space");
      }
    }
    await toggle(first);
    await expect(big).toBeInViewport();
    await toggle(big);
    await more("Show more from Journal 1");
    await expect(page.locator(".row-link")).toHaveCount(80);
    await toggle(big);
    await expect(next).toBeInViewport();
    await expect(page.locator(".row-link")).toHaveCount(0);
    await toggle(last);
    await expect(page.locator(".row-link")).toHaveCount(1);
    await page.locator(".row-link").click();
    await expect(
      page.getByRole("button", { name: "Back to list" }),
    ).toBeVisible();
    await page.reload();
    await page.getByRole("button", { name: "Back to list" }).click();
    await expect(last).toHaveAttribute("aria-expanded", "true");
    await expect(first).toHaveAttribute("aria-expanded", "false");
    await expect(big).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".row-link")).toBeFocused();
    await filters.focus();
    await expect(filters).toBeInViewport();
    await filters.click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByLabel("Publication", { exact: true })
      .selectOption("Journal 0");
    await dialog
      .getByLabel("Topic", { exact: true })
      .selectOption(JSON.stringify("Rivers"));
    await dialog.getByLabel("Sort order").selectOption("longest");
    await dialog.getByLabel("Group by publication").check();
    await dialog.getByRole("button", { name: "Show 833 articles" }).click();
    await expect(page.locator(".publication-group")).toHaveText("Journal 0");
    const row = page.locator(".row-link").nth(18);
    // A compositor scroll can arrive after Playwright's scroll request
    // resolves. Position the link in the page, then prove that the sample
    // is a real, tappable reading position before recording it for Back.
    await row.evaluate((el) =>
      el.scrollIntoView({ behavior: "instant", block: "center" }),
    );
    await expect(row).toBeInViewport({ ratio: 1 });
    const origin = await row.getAttribute("id");
    const top = await page.locator(".list-scroll").evaluate((e) => e.scrollTop);
    expect(top).toBeGreaterThan(0);
    const linkTop = await row.evaluate((el) => el.getBoundingClientRect().top);
    if (touch) await row.tap();
    else {
      await row.focus();
      await page.keyboard.press("Enter");
    }
    await expect(
      page.getByRole("button", { name: "Back to list" }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Back to list" }),
    ).toBeVisible();
    if (touch) await page.getByRole("button", { name: "Back to list" }).tap();
    else await page.goBack();
    await expect(page.locator("#" + origin)).toBeFocused();
    await expect
      .poll(() =>
        page
          .locator(".list-scroll")
          .evaluate((e, offset) => Math.abs(e.scrollTop - offset), top),
      )
      .toBeLessThan(3);
    await expect(page.locator("#" + origin)).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        page
          .locator("#" + origin)
          .evaluate(
            (el, y) => Math.abs(el.getBoundingClientRect().top - y),
            linkTop,
          ),
      )
      .toBeLessThan(3);
    await expect(input).toHaveValue("dispatch");
    await filters.focus();
    await expect(filters).toBeInViewport();
    await filters.click();
    await expect(dialog.getByLabel("Sort order")).toHaveValue("longest");
    await expect(dialog.getByLabel("Group by publication")).toBeChecked();
    await expect(dialog.getByLabel("Topic", { exact: true })).toHaveValue(
      JSON.stringify("Rivers"),
    );
    await expect(dialog.getByLabel("Publication", { exact: true })).toHaveValue(
      "Journal 0",
    );
    await dialog.getByRole("button", { name: "Close dialog" }).click();
    await page.getByRole("button", { name: "Clear all filters" }).click();
    await expect(page.locator(".count")).toHaveText("9000");
    await expect(input).toHaveValue("");
    await input.fill("marker00");
    await expect(page.locator(".count")).toHaveText("1000");
    const actions = page.getByRole("button", { name: "Library actions" });
    await page.getByRole("button", { name: "Open menu" }).focus();
    await page.getByRole("button", { name: "Open menu" }).click();
    await actions.click();
    await page
      .getByRole("button", { name: "Archive articles", exact: true })
      .click();
    const checks = page.getByRole("dialog").getByRole("checkbox");
    await checks.first().check();
    await page.getByRole("button", { name: "Show more matches" }).click();
    await checks.nth(55).check();
    await expect(page.getByText("2 selected", { exact: true })).toBeVisible();
    await page
      .getByRole("button", { name: "Select all 900 matching articles" })
      .click();
    await page.getByRole("button", { name: "Review archive" }).click();
    await page.getByRole("button", { name: "Confirm archive of 900" }).click();
    await expect(page.getByText("Archived 900 articles.")).toBeVisible();
    await page.getByRole("button", { name: "Close dialog" }).click();
    await page.getByRole("button", { name: "Clear all filters" }).click();
    await expect(page.locator(".count")).toHaveText("8100");
    await page.getByRole("button", { name: "Open menu" }).focus();
    await page.getByRole("button", { name: "Open menu" }).click();
    await actions.click();
    await page.getByRole("button", { name: "Undo last bulk archive" }).click();
    // Closing is deliberately ignored while the 900-row transaction is busy.
    await expect(
      page.getByText("Restored 900 articles from Archive.", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close dialog" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator(".count")).toHaveText("9000");
  } finally {
    await page.context().setOffline(false);
  }
}
