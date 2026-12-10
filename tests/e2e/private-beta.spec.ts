import { test } from "@playwright/test";
import { verifyPrivateBeta } from "../upgrade/private-beta";
test("upgrades the passage release to the opt-in personal AI beta and reads its grounded depths offline", async ({
  page,
}) => {
  test.setTimeout(150000);
  await verifyPrivateBeta(page);
});
