import { expect, test } from "@playwright/test";

test("the shell renders, and says so when there is no server", async ({ page }) => {
  await page.route(/\/(healthz|version|api\/)/, (route) => route.abort());
  await page.routeWebSocket(/\/ws/, (socket) => socket.close());

  await page.goto("/");
  await expect(page.getByRole("link", { name: "Argus", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Runs" })).toBeVisible();
  await expect(page.getByText("The Argus server doesn’t answer.")).toBeVisible();
});
