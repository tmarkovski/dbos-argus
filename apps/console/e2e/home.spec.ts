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

test("the theme follows the system until one is picked, and the pick is kept", async ({ page }) => {
  const html = page.locator("html");
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Theme: System" })).toBeVisible();
  await expect(html).not.toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveClass(/dark/);

  await page.getByRole("button", { name: "Theme: System" }).click();
  await page.getByRole("menuitemradio", { name: "Light" }).click();
  await expect(html).not.toHaveClass(/dark/);
  await page.reload();
  await expect(page.getByRole("button", { name: "Theme: Light" })).toBeVisible();
  await expect(html).not.toHaveClass(/dark/);

  await page.getByRole("button", { name: "Theme: Light" }).click();
  await page.getByRole("menuitemradio", { name: "System" }).click();
  await expect(html).toHaveClass(/dark/);
});
