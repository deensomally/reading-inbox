import { test } from "@playwright/test";
import { compareFeeds } from "../reading/performance.ts";
test("compares both production feeds on one varied 10,000 article library", async ({
  page,
}) => {
  test.setTimeout(260000);
  await compareFeeds(page);
});
