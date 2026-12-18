import { expect, test, type Page } from "@playwright/test";

const API = process.env.E2E_API_URL || "http://localhost:8000";

async function devLogin(page: Page, email: string, role: "user" | "admin" = "user") {
  const res = await page.request.post(`${API}/auth/dev-login`, { data: { email, role } });
  const { access_token } = await res.json();
  await page.goto("/");
  await page.evaluate((t) => localStorage.setItem("rd_token", t), access_token);
  return access_token as string;
}

test("register donor, create request, donor accepts, request fulfilled", async ({ page, browser }) => {
  const stamp = Date.now();

  // 1. A donor registers right next to Dhaka Medical College Hospital (via API for speed)
  const donorEmail = `e2e-donor-${stamp}@test.org`;
  const donorToken = (await (await page.request.post(`${API}/auth/dev-login`, { data: { email: donorEmail } })).json())
    .access_token;
  await page.request.post(`${API}/donors`, {
    headers: { Authorization: `Bearer ${donorToken}` },
    data: { blood_group: "AB-", lat: 23.7257, lng: 90.3977, phone: "01799999999", consent: true },
  });

  // 2. The family types a request in Banglish
  await devLogin(page, `e2e-family-${stamp}@test.org`);
  await page.goto("/");
  await page.fill("#need", "Dhaka Medical e AB- lagbe 1 bag, kal sokal");
  await page.getByRole("button", { name: "Find donors" }).click();
  await expect(page.getByRole("heading", { name: "Check the details" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "AB-" })).toBeChecked();
  await page.getByLabel("Phone for the donor to call").fill("01811111111");
  await page.getByRole("button", { name: "Confirm and contact donors" }).click();

  // 3. The live map page shows wave 1
  await expect(page).toHaveURL(/\/requests\/\d+/);
  await expect(page.getByText("Contacting the closest donors (5 km)")).toBeVisible();
  await expect(page.getByText("01799999999")).toHaveCount(0); // contact hidden before acceptance

  // 4. The donor accepts from the inbox
  const donorPage = await (await browser.newContext()).newPage();
  await donorPage.goto("/");
  await donorPage.evaluate((t) => localStorage.setItem("rd_token", t), donorToken);
  await donorPage.goto("/donor/inbox");
  await donorPage.getByRole("button", { name: "I can donate" }).click();
  await expect(donorPage.getByText(/Thank you/)).toBeVisible();

  // 5. The family sees the donor's number, then confirms the donation
  await expect(page.getByText("A donor is on the way")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/01799999999/)).toBeVisible();
  await page.getByRole("button", { name: "Blood received" }).click();
  await expect(page.getByText("Done. Blood received")).toBeVisible();
});
