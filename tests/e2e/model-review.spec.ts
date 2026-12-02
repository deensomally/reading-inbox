import { test, expect } from "@playwright/test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writeReview, type Trial } from "../../evaluation/review";
import type { CaseEdition } from "../../evaluation/corpus";

test("blind review keeps identities private and resumes a downloadable human scorecard", async ({
  page,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "reading-review-"));
  try {
    const caseEdition: CaseEdition = {
      title: "Survey",
      host: "publisher.example.org",
      topic: "Science",
      revision: 17,
      expectedHash: "case",
      hash: "case",
      paragraphs: [
        "The team counted three objects. <script>untrusted()</script>",
      ],
      coverage: "excerpt",
      url: "https://publisher.example.org/17",
      license: "CC BY",
      review: "Check the count in passage 1.",
    };
    const trial: Trial = {
      anonymous: "abc",
      hash: "case",
      depth: "brief",
      outcome: "ok",
      paragraphs: ["The study counted three objects."],
      evidence: [[1]],
      model: "hidden-provider",
      engine: "hidden-engine",
      inputTokens: 24,
      outputTokens: 8,
      micros: 0,
      elapsedMs: 16,
      cacheMs: 1,
      phase: "warm",
    };
    writeReview(dir, [caseEdition], [trial]);
    const file = join(dir, "blind-review.html"),
      html = readFileSync(file, "utf8");
    expect(html).not.toContain("hidden-provider");
    expect(html).not.toContain("hidden-engine");
    await page.goto(pathToFileURL(file).href);
    await page.locator("summary").click();
    const field = page.getByRole("group", { name: "brief · response 1" });
    await expect(field).toContainText("three objects. [1]");
    await expect(
      page.getByText("<script>untrusted()", { exact: false }),
    ).toBeVisible();
    for (const select of await field.locator(".rating").all())
      await select.selectOption("4");
    await field.getByLabel("Accept this response").check();
    await field.getByLabel("Partial source").selectOption("accurate");
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download scorecard" }).click();
    const download = await pending;
    const scorefile = join(dir, "scorecard.json");
    await download.saveAs(scorefile);
    expect(JSON.parse(readFileSync(scorefile, "utf8")).abc).toMatchObject({
      ratings: [4, 4, 4, 4, 4],
      accepted: true,
      partial: "accurate",
      invention: false,
      unsupported: false,
    });
    await page.reload();
    await page.getByLabel("Resume a saved scorecard").setInputFiles(scorefile);
    await expect(page.getByRole("status")).toHaveText(
      "Restored matching responses.",
    );
    await page.locator("summary").click();
    await expect(field.locator(".rating").first()).toHaveValue("4");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
