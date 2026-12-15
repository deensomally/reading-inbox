import { expect, type Page } from "@playwright/test";
import { menu } from "../owner/journey.ts";

export async function depthSettings(page: Page) {
  await (
    await menu(page)
  )
    .getByRole("button", { name: "Application settings" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Application settings" });
  const choices = dialog.getByRole("group", { name: "Reading depths" });
  await expect(choices).toBeVisible();
  return {
    dialog,
    brief: choices.getByRole("checkbox", { name: "Enable Brief" }),
    understanding: choices.getByRole("checkbox", {
      name: "Enable Understanding",
    }),
    status: choices.getByRole("status"),
    close: () => dialog.getByRole("button", { name: "Close dialog" }).click(),
  };
}
export async function setReadingDepths(
  page: Page,
  brief = true,
  understanding = true,
) {
  const form = await depthSettings(page);
  for (const [choice, enabled] of [
    [form.brief, brief],
    [form.understanding, understanding],
  ] as const) {
    if ((await choice.isChecked()) !== enabled) {
      const saved = page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/reading-depths") &&
          r.request().postDataJSON()?.[
            choice === form.brief ? "brief" : "understanding"
          ].enabled === enabled,
      );
      await choice.click();
      await expect(choice).toBeChecked({ checked: enabled });
      expect((await saved).ok()).toBe(true);
    }
  }
  await expect(form.status).toContainText("Shared with your paired readers");
  await form.close();
}
