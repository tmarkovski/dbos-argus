import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route(/\/(healthz$|version$|api\/)/, (route) => route.abort());
  await page.routeWebSocket(/\/ws/, (socket) => socket.close());
});

test("the shell renders, and says so when there is no server", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Argus", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Runs" })).toBeVisible();
  await expect(page.getByText("The Argus server doesn’t answer.")).toBeVisible();
});

test("the overview opens on the last hour, then on the range that was picked last", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Main" });
  await page.goto("/");
  await expect(page).toHaveURL(/#\/\?range=1h$/);

  await page.goto("/#/?range=7d");
  await nav.getByRole("link", { name: "Runs" }).click();
  await expect(page).toHaveURL(/#\/runs\/$/);
  await nav.getByRole("link", { name: "Overview" }).click();
  await expect(page).toHaveURL(/#\/\?range=7d$/);

  await page.goto("about:blank");
  await page.goto("/");
  await expect(page).toHaveURL(/#\/\?range=7d$/);
});
