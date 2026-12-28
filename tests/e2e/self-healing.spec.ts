import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { admin, anon, authFile, createTicket, mailTo, signedIn, uniq, USERS } from "./helpers";

// The system recovers by itself: docs/self-healing.md. Playwright starts the app with a 10 MB
// database limit (playwright.config.ts), so the maintenance run always finds it almost full.

// One at a time: several of these tests run the maintenance and look at the same thresholds.
test.describe.configure({ mode: "default" });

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

test("the managers' bell shows each space threshold once, and a technician's never does", async ({ request, browser }) => {
  const db = admin();
  await db.from("capacity_notices").delete().gte("level", 0);
  await db.from("maintenance_state").update({ level: 0 }).eq("key", "capacity");
  await runMaintenance(request); // the tests run with a tiny space limit, so this passes a threshold
  const { data: notice } = await db.from("capacity_notices").select("level, backup").single();
  expect(notice!.backup).toMatch(/^backup-/);

  const inbox = async (role: "manager" | "field") => {
    const context = await browser.newContext({ storageState: authFile(role) });
    const { capacity } = await (await context.request.get("/admin/inbox")).json();
    await context.close();
    return capacity;
  };
  expect((await inbox("manager")).level).toBe(notice!.level);
  expect(await inbox("field")).toBeNull();

  const context = await browser.newContext({ storageState: authFile("manager") });
  const page = await context.newPage();
  await page.goto("/admin");
  await page.getByRole("button", { name: /התראות חדשות/ }).click();
  await page.getByRole("link", { name: /המקום במערכת מלא/ }).click();
  await expect(page.locator("#backups")).toBeInViewport();
  await expect.poll(() => inbox("manager")).toBeNull();
  await context.close();

  await runMaintenance(request); // the same threshold is not news
  expect(await inbox("manager")).toBeNull();
  await db.from("capacity_notices").upsert({ level: 99, used_percent: 99, backup: null }); // a higher one is
  expect((await inbox("manager")).level).toBe(99);
  await db.from("capacity_notices").delete().eq("level", 99);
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

test("when files take too much space, only old closed tickets lose theirs, the oldest first", async () => {
  const db = admin();
  const closed = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const add = async (fields: Record<string, unknown>) => {
    const path = `test/${randomUUID()}.pdf`;
    await db.storage.from("attachments").upload(path, Buffer.from("%PDF-1.4 test"), { contentType: "application/pdf" });
    return (await createTicket({ attachment_path: path, ...fields })).id;
  };
  const [newer, older, recent, open] = [
    await add({ status: "resolved", closed_at: closed(40) }), await add({ status: "resolved", closed_at: closed(90) }),
    await add({ status: "resolved", closed_at: closed(10) }), await add({ created_at: closed(300) }),
  ];
  const ids = ((await db.rpc("removable_files", { p_limit: 1000 })).data as { id: number; bytes: number }[]).map((r) => r.id);
  expect(ids).not.toContain(recent);
  expect(ids).not.toContain(open);
  expect(ids.indexOf(older)).toBeGreaterThanOrEqual(0);
  expect(ids.indexOf(older)).toBeLessThan(ids.indexOf(newer));
});

test("old details leave the site only after a manager downloaded the backup that holds them", async ({ browser, request }) => {
  const db = admin();
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const name = uniq();
  const make = (days: number, fields = {}) => createTicket({
    requester_name: name, requester_email: "someone@test.local", status: "resolved", updated_at: daysAgo(days),
    created_at: daysAgo(days + 1), taken_at: daysAgo(days + 1), closed_at: daysAgo(days), ...fields,
  });
  const [old, young, open] = [await make(400), await make(300), await make(400, { status: "in_progress", closed_at: null })];
  await db.from("ticket_events").insert({ ticket_id: old.id, kind: "reply", body: "private text", is_public: true });
  await db.from("ticket_feedback").insert({ ticket_id: old.id, rating: 5, comment: "private comment" });
  const read = async (id: number) =>
    (await db.from("tickets").select("requester_name, requester_email, description, category, closed_at, archived_at, sla_met").eq("id", id).single()).data!;
  const before = await read(old.id);

  const manager = await browser.newContext({ storageState: authFile("manager") });
  const page = await manager.newPage();
  await page.goto("/admin/handlers");
  await page.getByRole("button", { name: "יצירת גיבוי עכשיו" }).click();
  await expect(page.getByRole("status")).toContainText("הגיבוי נוצר");
  const late = await make(500); // closed long ago, but not in the file

  // A backup that nobody downloaded is not enough. (Another test may have downloaded an older one, without these tickets.)
  await runMaintenance(request);
  expect((await read(old.id)).archived_at).toBeNull();

  const link = await page.locator("#backups").getByRole("link", { name: /גיבוי מ/ }).first().getAttribute("href");
  expect((await manager.request.get(link!)).status()).toBe(200);
  await manager.close();
  await expect.poll(async () => (await read(old.id)).archived_at).not.toBeNull();

  const after = await read(old.id);
  expect(after).toMatchObject({ category: before.category, closed_at: before.closed_at, sla_met: before.sla_met, requester_email: null });
  expect(after.requester_name).not.toBe(name);
  expect((await db.from("ticket_events").select("id").eq("ticket_id", old.id)).data).toEqual([]);
  expect((await db.from("ticket_feedback").select("rating, comment").eq("ticket_id", old.id).single()).data).toEqual({ rating: 5, comment: null });
  for (const t of [young, open, late]) expect(await read(t.id)).toMatchObject({ requester_name: name, archived_at: null });
  expect((await db.from("backups").select("used_at").eq("name", link!.split("/").pop()!).single()).data!.used_at).not.toBeNull();
});

test("the repair data is closed to everyone but the server", async () => {
  for (const c of [anon(), await signedIn(USERS.field), await signedIn(USERS.manager)]) {
    for (const table of ["mail_outbox", "system_repairs", "maintenance_state", "backups"])
      expect((await c.from(table).select("*")).error, table).not.toBeNull();
    for (const call of ["claim_mail", "archive_tickets", "removable_files"])
      expect((await c.rpc(call, {})).error, call).not.toBeNull();
    expect((await c.from("capacity_notices").insert({ level: 1, used_percent: 1 })).error).not.toBeNull();
    expect((await c.storage.from("backups").list()).data ?? []).toEqual([]); // only through the app, which checks the role
  }
});

test.describe("settings", () => {
  test.use({ storageState: authFile("manager") });

  test("a manager can test the space alert: file, bell and e-mail, and nothing is deleted", async ({ page }) => {
    const db = admin();
    const closed = new Date(Date.now() - 100 * 86_400_000).toISOString();
    const path = `test/${randomUUID()}.pdf`;
    const ticket = await createTicket({ status: "resolved", closed_at: closed, attachment_path: path });
    const level = async () => (await db.from("maintenance_state").select("level").eq("key", "capacity").single()).data;
    const before = await level();
    await db.from("capacity_notices").delete().gte("level", 0);

    await page.goto("/admin/handlers");
    await page.locator("#backups").getByRole("button", { name: "הפעלת בדיקה" }).click();
    await expect(page.getByRole("status").filter({ hasText: "הבדיקה הופעלה" })).toBeVisible();
    const mail = await mailTo(USERS.manager, "בדיקה: התראת מקום");
    const link = mail.Text.match(/\/admin\/backups\/backup-[\d-]+\.xlsx/)![0];
    expect((await db.from("capacity_notices").select("level, backup").single()).data).toEqual({ level: 0, backup: link.split("/").pop() });
    expect(await level()).toEqual(before);
    expect((await db.from("tickets").select("attachment_path, archived_at").eq("id", ticket.id).single()).data)
      .toEqual({ attachment_path: path, archived_at: null });

    await page.goto("/admin");
    await page.getByRole("button", { name: /התראות חדשות/ }).click();
    await page.getByRole("link", { name: /בדיקה: כך תיראה/ }).click();
    await expect.poll(async () => (await (await page.request.get("/admin/inbox")).json()).capacity).toBeNull();
  });

  test("the managers' mailbox is checked, and the repairs stay behind the scenes", async ({ page }) => {
    await page.goto("/admin/handlers");
    await expect(page.getByText("תיקון עצמי")).toHaveCount(0);
    const section = page.locator("#backups");
    await section.getByLabel("מייל להתראות למנהלים").fill("not an address");
    await section.getByRole("button", { name: "שמירה" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "לא תקינה" })).toBeVisible();
  });
});
