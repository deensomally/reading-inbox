import { test } from "@playwright/test";
import { verifyPassageUpgrade } from "../upgrade/passages";

test("a paired reader upgrades to publisher passages and Original with its cached library offline", async ({
  page,
}) => {
  test.setTimeout(120000);
  await verifyPassageUpgrade(page);
});
