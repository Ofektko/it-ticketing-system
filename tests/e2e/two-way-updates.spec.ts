import { expect, test, type Browser } from "@playwright/test";
import { admin, authFile, createTicket, mailSubjects, mailTo, signedIn, uniq, USERS } from "./helpers";

/** 30 calendar days back: past every response target as long as the clock runs. */
const MONTH_AGO = new Date(Date.now() - 30 * 86_400_000).toISOString();
const mailbox = (name: string) => `${name.split(" ")[1]}@test.local`;
const ticketRow = async (id: number) =>
  (await admin().from("tickets").select("status, overdue").eq("id", id).single()).data;

/** The requester: another browser, not logged in. */
async function requester(browser: Browser, path: string) {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto(path);
  return page;
}

test.use({ storageState: authFile("field") });

test("IT replies and waits, one e-mail arrives, the requester answers and the clock runs again", async ({ page, browser }) => {
  const name = uniq("TwoWay");
  const email = mailbox(name);
  const t = await createTicket({ requester_name: name, requester_email: email, category: "screen", urgency: "critical", created_at: MONTH_AGO });
  expect((await ticketRow(t.id))?.overdue).toBe(true);

  // IT asks a question and marks the ticket as waiting, in one step
  await page.goto(`/admin/tickets/${t.id}`);
  await page.locator("#comment").fill("איזה דגם המסך?");
  await page.getByLabel("שליחה כתשובה למשתמש").check();
  await page.getByLabel("העברה למצב ממתין לתשובת משתמש").check();
  await page.getByRole("button", { name: "שליחה למשתמש" }).click();
  await expect(page.getByText(/סטטוס שונה: חדשה ← ממתינה לתגובת לקוח/)).toBeVisible();
  expect(await ticketRow(t.id)).toEqual({ status: "waiting", overdue: false }); // clock stopped

  const mail = await mailTo(email, "אנחנו מחכים לתשובה ממך");
  expect(mail.Text).toContain("איזה דגם המסך?");
  expect(await mailSubjects(email)).toHaveLength(1); // reply + waiting = one e-mail
  const link = new URL(mail.Text.match(/https?:\/\/\S+\/t\/\S+/)![0]);

  // The requester follows the link from the e-mail and answers
  const theirs = await requester(browser, link.pathname + link.hash);
  await expect(theirs.getByText("ממתינה לתגובתך", { exact: true })).toBeVisible();
  await expect(theirs.getByText("ממתינה לתגובת לקוח")).toHaveCount(0); // staff wording
  await theirs.getByLabel("הצוות מחכה לתשובה שלך").fill("דגם 24 אינץ', ליד החלון");
  await theirs.getByRole("button", { name: "שליחה לצוות" }).click();
  await expect(theirs.getByText("התשובה נשלחה ✓")).toBeVisible();
  await expect(theirs.getByText("דגם 24 אינץ', ליד החלון")).toBeVisible();

  // Back in progress, and the clock is running
  expect(await ticketRow(t.id)).toEqual({ status: "in_progress", overdue: true });
  const { data: waits } = await admin()
    .from("ticket_status_log").select("ended_at").eq("ticket_id", t.id).eq("status", "waiting");
  expect(waits).toHaveLength(1);
  expect(waits![0].ended_at).not.toBeNull();

  // The bell shows it, opens the ticket ready to reply, and then stops counting it
  await page.goto("/admin");
  await expect(page.locator("[data-inbox-count]")).toBeVisible();
  await page.getByRole("button", { name: /הודעות חדשות ממשתמשים/ }).click();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/tickets/${t.id}\\?reply=1`));
  await expect(page.locator("#comment")).toBeFocused();
  await expect(page.getByLabel("שליחה כתשובה למשתמש")).toBeChecked();
  const field = await signedIn(USERS.field);
  const mine = async () => {
    const { data } = await field.rpc("requester_inbox", { p_limit: 50 });
    return (data as { items: { ticket_id: number }[] }).items.filter((i) => i.ticket_id === t.id).length;
  };
  await expect.poll(mine).toBe(0);
});

test("moving to waiting from the status box e-mails the open question", async ({ page }) => {
  const name = uniq("Wait");
  const t = await createTicket({ requester_name: name, requester_email: mailbox(name), category: "screen" });
  await admin().from("ticket_events").insert({ ticket_id: t.id, kind: "reply", body: "מתי נוח שנגיע?", is_public: true });
  await page.goto(`/admin/tickets/${t.id}`);
  await page.getByLabel("סטטוס").selectOption("waiting");
  await page.getByRole("button", { name: "שמירה" }).click();
  expect((await mailTo(mailbox(name), "אנחנו מחכים לתשובה ממך")).Text).toContain("מתי נוח שנגיע?");
});

test("an internal note is not e-mailed and not shown to the requester", async ({ page, browser }) => {
  const name = uniq("Note");
  const t = await createTicket({ requester_name: name, requester_email: mailbox(name), category: "screen" });
  await page.goto(`/admin/tickets/${t.id}`);
  await page.locator("#comment").fill("הערה פנימית בלבד");
  await page.getByRole("button", { name: "הוספה" }).click();
  await expect(page.getByText("הערה פנימית בלבד")).toBeVisible();
  const { count } = await admin()
    .from("ticket_events").select("id", { count: "exact", head: true }).eq("ticket_id", t.id).in("kind", ["email", "email_sent"]);
  expect(count).toBe(0);
  const theirs = await requester(browser, `/t/${t.tracking_token}`);
  await expect(theirs.getByRole("button", { name: "שליחה לצוות" })).toBeVisible();
  await expect(theirs.getByText("הערה פנימית בלבד")).toHaveCount(0);
});

test("a closed ticket takes no reply, even from a page that was left open", async ({ browser }) => {
  const t = await createTicket({ category: "screen" });
  const theirs = await requester(browser, `/t/${t.tracking_token}`);
  await theirs.locator("#reply-text").fill("עוד שאלה");
  await admin().from("tickets").update({ status: "resolved" }).eq("id", t.id);
  await theirs.getByRole("button", { name: "שליחה לצוות" }).click();
  await expect(theirs.getByText("הפנייה כבר נסגרה")).toBeVisible();
  await theirs.reload();
  await expect(theirs.locator("#reply-text")).toHaveCount(0);
  const { count } = await admin()
    .from("ticket_events").select("id", { count: "exact", head: true }).eq("ticket_id", t.id).eq("kind", "requester_reply");
  expect(count).toBe(0);
});

test("replies are limited per ticket, and the text is kept", async ({ browser }) => {
  const t = await createTicket({ category: "screen" });
  await admin().from("ticket_events").insert(
    Array.from({ length: 10 }, () => ({ ticket_id: t.id, kind: "requester_reply", body: "הצפה", is_public: true })));
  const theirs = await requester(browser, `/t/${t.tracking_token}`);
  await theirs.locator("#reply-text").fill("הודעה נוספת");
  await theirs.getByRole("button", { name: "שליחה לצוות" }).click();
  await expect(theirs.getByText("נשלחו הרבה תשובות בזמן קצר")).toBeVisible();
  await expect(theirs.locator("#reply-text")).toHaveValue("הודעה נוספת");
});

test("the inbox is scoped to the team, and read marks are private to each login", async () => {
  const t = await createTicket({ category: "screen" }); // screen → team field
  const { data: e } = await admin()
    .from("ticket_events").insert({ ticket_id: t.id, kind: "requester_reply", body: "בדיקת היקף", is_public: true }).select("id").single();
  const clients = { field: await signedIn(USERS.field), desk: await signedIn(USERS.desk), manager: await signedIn(USERS.manager) };
  const sees = async (c: (typeof clients)["field"]) => {
    const { data, error } = await c.rpc("requester_inbox", { p_limit: 50 });
    expect(error).toBeNull();
    return (data as { items: { id: number }[] }).items.some((i) => i.id === e!.id);
  };
  expect(await sees(clients.field)).toBe(true);
  expect(await sees(clients.manager)).toBe(true);
  expect(await sees(clients.desk)).toBe(false);

  expect((await clients.field.rpc("mark_ticket_read", { p_ticket: t.id, p_event: e!.id })).error).toBeNull();
  expect(await sees(clients.field)).toBe(false);
  expect(await sees(clients.manager)).toBe(true);
  const { data: others } = await clients.manager.from("ticket_reads").select("ticket_id").eq("ticket_id", t.id);
  expect(others).toEqual([]);
});
