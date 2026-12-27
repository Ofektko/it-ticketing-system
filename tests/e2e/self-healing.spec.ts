import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { admin, anon, authFile, createTicket, mailTo, signedIn, uniq, USERS } from "./helpers";

// The system recovers by itself: docs/self-healing.md. Playwright starts the app with a 10 MB
// database limit (playwright.config.ts), so the maintenance run always finds it almost full.

/** The quick repairs run at most every two minutes; make them due and give them a request to run behind. */
async function heal(request: APIRequestContext) {
  await admin().from("maintenance_state").delete().eq("key", "quick");
  expect((await request.get("/api/health")).status()).toBe(200);
}
const runMaintenance = (request: APIRequestContext) =>
  request.get("/api/cron/maintenance", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });

async function fillForm(page: Page, name: string, description: string) {
  await page.getByLabel("שם מלא").fill(name);
  await page.getByLabel("טלפון ליצירת קשר").fill("050-0000000");
  await page.getByLabel("קומה").selectOption("1");
  await page.getByLabel("מספר חדר או אזור").fill("101");
  await page.locator("label", { has: page.getByRole("radio", { name: "מדפסת", exact: true }) }).click();
  await page.getByLabel("הסבר מפורט של הפנייה").fill(description);
}
const send = (page: Page) => page.getByRole("button", { name: "שליחת פנייה" }).click();

test("an e-mail that failed is sent again, and the ticket's history says so", async ({ request }) => {
  const t = await createTicket();
  const to = `${randomUUID()}@test.local`;
  const { error } = await admin().from("mail_outbox").insert({
    ticket_id: t.id, label: "לפונה", recipient: to, subject: "Second try", html: "<p>x</p>", body_text: "x",
    next_attempt_at: new Date(Date.now() - 1000).toISOString(),
  });
  expect(error).toBeNull();

  await heal(request);
  await mailTo(to, "Second try");
  await expect.poll(async () => (await admin().from("mail_outbox").select("id").eq("ticket_id", t.id)).data).toEqual([]);
  await expect
    .poll(async () => (await admin().from("ticket_events").select("body").eq("ticket_id", t.id).eq("kind", "email_sent")).data?.[0]?.body)
    .toContain("בניסיון חוזר");
});

test("a ticket the requester answered does not stay stuck on waiting", async ({ request }) => {
  const [stuck, waiting] = await Promise.all([createTicket({ status: "waiting" }), createTicket({ status: "waiting" })]);
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  await admin().from("ticket_events").insert({ ticket_id: stuck.id, kind: "requester_reply", body: "answer", is_public: true, created_at: at(5) });
  // Here the team asked something new after the answer: waiting is right.
  await admin().from("ticket_events").insert({ ticket_id: waiting.id, kind: "requester_reply", body: "answer", is_public: true, created_at: at(5) });
  await admin().from("ticket_events").insert({ ticket_id: waiting.id, kind: "reply", body: "question", is_public: true, created_at: at(4) });

  await heal(request);
  const status = async (id: number) => (await admin().from("tickets").select("status").eq("id", id).single()).data?.status;
  await expect.poll(() => status(stuck.id)).toBe("in_progress");
  expect(await status(waiting.id)).toBe("waiting");
});

test("maintenance removes old files, and backs everything up when space runs out", async ({ request, browser }) => {
  const db = admin();
  const path = `test/${randomUUID()}.pdf`;
  await db.storage.from("attachments").upload(path, Buffer.from("%PDF-1.4 test"), { contentType: "application/pdf" });
  const old = await createTicket({ status: "resolved", attachment_path: path, closed_at: new Date(Date.now() - 200 * 86_400_000).toISOString() });
  const recent = await createTicket({ status: "resolved", attachment_path: `${path}-recent`, closed_at: new Date().toISOString() });
  await db.from("maintenance_state").update({ level: 0 }).eq("key", "capacity");

  const res = await runMaintenance(request);
  expect(res.status()).toBe(200);
  const { data: files } = await db.from("tickets").select("id, attachment_path").in("id", [old.id, recent.id]).order("id");
  expect(files!.find((f) => f.id === old.id)!.attachment_path).toBeNull();
  expect(files!.find((f) => f.id === recent.id)!.attachment_path).not.toBeNull();
  expect((await db.storage.from("attachments").download(path)).error).not.toBeNull();

  // The managers get a link, not the file.
  const mail = await mailTo(USERS.manager, "המקום מלא");
  const link = mail.Text.match(/\/admin\/backups\/backup-[\d-]+\.xlsx/)![0];
  const as = async (role?: "manager" | "field") => {
    const context = await browser.newContext(role ? { storageState: authFile(role) } : {});
    const answer = await context.request.get(link);
    const result = { url: answer.url(), status: answer.status(), body: await answer.body() };
    await context.close();
    return result;
  };
  const file = await as("manager");
  expect(file.status).toBe(200);
  expect(file.body.subarray(0, 2).toString()).toBe("PK"); // an .xlsx file is a zip archive
  expect((await as("field")).status).toBe(404);
  expect((await as()).url).toContain("/admin/login");

  // Same threshold, next day: no second file.
  const count = async () => (await db.from("system_repairs").select("id", { count: "exact", head: true }).eq("kind", "backup_created")).count;
  const before = await count();
  await runMaintenance(request);
  expect(await count()).toBe(before);
});

test("a file without a ticket is found, a file with one is not", async () => {
  const db = admin();
  const [lost, used] = [`test/${randomUUID()}.pdf`, `test/${randomUUID()}.pdf`];
  for (const p of [lost, used]) await db.storage.from("attachments").upload(p, Buffer.from("%PDF-1.4 test"), { contentType: "application/pdf" });
  await createTicket({ attachment_path: used });
  const orphans = async (grace: string) =>
    ((await db.rpc("orphan_attachments", { p_limit: 1000, p_grace: grace })).data as { name: string }[]).map((r) => r.name);
  expect(await orphans("0 seconds")).toContain(lost);
  expect(await orphans("0 seconds")).not.toContain(used);
  expect(await orphans("24 hours")).not.toContain(lost); // may belong to a form that is being sent right now
  await db.storage.from("attachments").remove([lost]);
});

test("sending the same request twice opens one ticket; a different one gets its own", async ({ browser }) => {
  const id = randomUUID();
  const name = uniq();
  const submit = async (description: string) => {
    const page = await browser.newPage();
    await page.goto("/");
    await fillForm(page, name, description);
    await page.locator("input[name=submission_id]").evaluate((el, value) => ((el as HTMLInputElement).value = value), id);
    await send(page);
    await page.waitForURL(/\/t\//);
    const url = new URL(page.url()).pathname;
    await page.close();
    return url;
  };
  const first = await submit("The printer is jammed");
  expect(await submit("The printer is jammed")).toBe(first);
  expect(await submit("The toner is empty")).not.toBe(first);
  const { count } = await admin().from("tickets").select("id", { count: "exact", head: true }).eq("requester_name", name);
  expect(count).toBe(2);
});

test("a form whose sending was cut off comes back filled in", async ({ page }) => {
  await page.goto("/");
  const name = uniq();
  await fillForm(page, name, "The connection drops while sending");
  let cut = true;
  await page.route("**/*", (route) => {
    if (cut && route.request().method() === "POST") {
      cut = false;
      return route.abort("connectionreset");
    }
    return route.continue();
  });
  await send(page);

  await expect(page.getByText("השליחה נקטעה והדף נטען מחדש")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("הסבר מפורט של הפנייה")).toHaveValue("The connection drops while sending");
  await send(page);
  await page.waitForURL(/\/t\//);
  const { count } = await admin().from("tickets").select("id", { count: "exact", head: true }).eq("requester_name", name);
  expect(count).toBe(1);

  await page.goto("/"); // an ordinary visit starts clean
  await expect(page.getByLabel("שם מלא")).toHaveValue(name);
  await expect(page.getByLabel("הסבר מפורט של הפנייה")).toHaveValue("");
});

test("repair data is closed: the queue to everyone, the history to technicians", async ({ page }) => {
  const [visitor, tech, manager] = [anon(), await signedIn(USERS.field), await signedIn(USERS.manager)];
  await admin().from("system_repairs").insert({ kind: "mail_resent" });
  for (const c of [visitor, tech, manager]) expect((await c.from("mail_outbox").select("id")).error).not.toBeNull();
  for (const c of [visitor, tech, manager]) expect((await c.rpc("claim_mail", {})).error).not.toBeNull();
  expect((await visitor.from("system_repairs").select("id")).error).not.toBeNull();
  expect((await tech.from("system_repairs").select("id")).data).toEqual([]);
  expect((await manager.from("system_repairs").select("id").limit(1)).data).toHaveLength(1);
  expect((await manager.storage.from("backups").list()).data ?? []).toEqual([]); // only through the app, which checks the role
  await page.goto("/admin/handlers"); // logged out
  await expect(page).toHaveURL(/\/admin\/login/);
});

test.describe("settings", () => {
  test.use({ storageState: authFile("manager") });

  test("a manager sees the repairs and can make a backup", async ({ page }) => {
    await admin().from("system_repairs").insert({ kind: "mail_resent", amount: 3 });
    await page.goto("/admin/handlers");
    const section = page.locator("#self-healing");
    await expect(section.getByText("מיילים שנכשלו ונשלחו שוב בהצלחה").first()).toBeVisible();
    await section.getByRole("button", { name: "יצירת גיבוי עכשיו" }).click();
    await expect(page.getByRole("status")).toContainText("הגיבוי נוצר");
    await expect(section.getByRole("link", { name: /גיבוי מ/ }).first()).toBeVisible();

    await section.getByLabel("מייל להתראות למנהלים").fill("not an address");
    await section.getByRole("button", { name: "שמירה" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "לא תקינה" })).toBeVisible();
  });
});
