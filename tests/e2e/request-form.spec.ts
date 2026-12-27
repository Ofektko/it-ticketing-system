import { expect, test } from "@playwright/test";
import { admin, createTicket, mailTo, uniq } from "./helpers";

async function fillForm(page: import("@playwright/test").Page, v: { name: string; email?: string; phone?: string; category: string; description: string }) {
  await page.goto("/");
  await page.getByLabel("שם מלא").fill(v.name);
  if (v.email) await page.getByLabel("דואר אלקטרוני למען מעקב אחר סטטוס התקלה").fill(v.email);
  await page.getByLabel("טלפון ליצירת קשר").fill(v.phone ?? "050-1234567");
  await page.getByLabel("קומה").selectOption("1");
  await page.getByLabel("מספר חדר או אזור").fill("101");
  // The radio itself is visually hidden; the user clicks its card (label).
  await page.locator("label", { has: page.getByRole("radio", { name: v.category, exact: true }) }).click();
  await page.locator("#description").fill(v.description);
}

test("an employee submits a request, gets a tracking page and a confirmation e-mail", async ({ page }) => {
  const name = uniq("Requester");
  const email = `${name.split(" ")[1]}@test.local`;
  await fillForm(page, { name, email, category: "מדפסת", description: "המדפסת לא מדפיסה" });
  await page.getByRole("button", { name: "שליחת פנייה" }).click();

  await expect(page).toHaveURL(/\/t\/[0-9a-f-]{36}\?new=1/);
  await expect(page.getByText("מספר הפנייה שלך")).toBeVisible();

  const { data } = await admin().from("tickets").select("id, team, urgency, status").eq("requester_name", name).single();
  expect(data).toMatchObject({ team: "desk", urgency: "normal", status: "new" }); // printer → desk (category_routing)
  await expect(page.getByText(`#${data!.id}`).first()).toBeVisible();

  const mail = await mailTo(email, `פנייה מס' ${data!.id}`);
  expect(mail.Text).toContain("למקרה שלא שמרת או איבדת את דף המעקב");
  expect(mail.Text).toMatch(/\/t\/[0-9a-f-]{36}/);
});

test("work-stopping text marks the ticket critical", async ({ page }) => {
  const name = uniq("Critical");
  await fillForm(page, { name, category: "בעיה במסך", description: "המחשב לא עולה, אני לא יכול לעבוד" });
  await page.getByRole("button", { name: "שליחת פנייה" }).click();
  await expect(page).toHaveURL(/\/t\//);

  const { data } = await admin().from("tickets").select("urgency, work_stopped, team").eq("requester_name", name).single();
  expect(data).toMatchObject({ urgency: "critical", work_stopped: true, team: "field" });
});

test("server-side validation keeps what was typed", async ({ page }) => {
  const name = uniq("Invalid");
  await fillForm(page, { name, phone: "abc", category: "מדפסת", description: "בדיקת שגיאת טלפון" });
  await page.getByRole("button", { name: "שליחת פנייה" }).click();

  await expect(page.getByText("מספר טלפון לא תקין")).toBeVisible();
  await expect(page.getByLabel("שם מלא")).toHaveValue(name);
  const { count } = await admin().from("tickets").select("id", { count: "exact", head: true }).eq("requester_name", name);
  expect(count).toBe(0);
});

test("the tracking page updates by itself while the requester is looking at it", async ({ page }) => {
  const t = await createTicket({ requester_name: uniq("Live") });
  await page.goto(`/t/${t.tracking_token}`);
  await expect(page.locator("[data-live]")).toBeVisible();
  await expect(page.getByText("עדיין אין עדכונים.")).toBeVisible();

  // IT answers while the page stays open: no reload, no click
  const reply = uniq("reply");
  const { error } = await admin().from("ticket_events").insert({ ticket_id: t.id, kind: "reply", body: reply, is_public: true });
  expect(error).toBeNull();
  await admin().from("tickets").update({ status: "in_progress" }).eq("id", t.id);

  await expect(page.getByText(reply)).toBeVisible({ timeout: 25_000 });
  await expect(page.getByText("בטיפול").first()).toBeVisible();
});

test("the contact card lists the team, its hours and one number per row", async ({ page }) => {
  const contact = { contact_main_phone: "03-555-0100", contact_internal_phone: "5550101", contact_voip: "50102", contact_note: "א׳–ה׳ 9:00–17:00" };
  const t = await createTicket({ requester_name: uniq("Contact") });
  const { error } = await admin().from("teams").update(contact).eq("slug", t.team);
  expect(error).toBeNull();

  try {
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/t/${t.tracking_token}`);
      const card = page.locator("section", { has: page.getByRole("heading", { name: "צריכים ליצור קשר?" }) });
      const items = [
        card.getByRole("heading", { name: /^צוות / }),
        card.getByText(contact.contact_note),
        card.getByText(contact.contact_main_phone, { exact: true }),
        card.getByText(contact.contact_internal_phone, { exact: true }),
        card.getByText(contact.contact_voip, { exact: true }),
      ];
      let bottom = 0;
      for (const item of items) {
        const box = (await item.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(bottom); // each one starts below the previous one
        bottom = box.y + box.height;
        expect(box.height).toBeLessThan(35); // on one line
      }
      await expect(card.getByRole("link")).toHaveAttribute("href", "tel:035550100");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
  } finally {
    const empty = { contact_main_phone: null, contact_internal_phone: null, contact_voip: null, contact_note: null };
    await admin().from("teams").update(empty).eq("slug", t.team);
  }
});
