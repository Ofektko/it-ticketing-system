import { expect, test } from "@playwright/test";
import { capacityStep } from "@/lib/capacity";
import { ExportStats, type StatTicket } from "@/lib/export-stats";
import { conversationCells, writtenBy } from "@/lib/ticket-export";
import { isPermanentMailError, isTransient, withRetry } from "@/lib/retry";

test("only failures that can pass by themselves are tried again", () => {
  expect(isTransient({ message: "TypeError: fetch failed", code: "" })).toBe(true);
  expect(isTransient({ message: "TimeoutError: The operation was aborted due to timeout" })).toBe(true);
  expect(isTransient({ code: "57P01", message: "terminating connection" })).toBe(true);
  expect(isTransient({ code: "PGRST003", message: "Timed out acquiring connection" })).toBe(true);
  expect(isTransient({ statusCode: "503", message: "Service Unavailable" })).toBe(true);

  expect(isTransient({ code: "23505", message: "duplicate key" })).toBe(false);
  expect(isTransient({ code: "23514", message: "check constraint on network" })).toBe(false);
  expect(isTransient({ code: "PGRST116", message: "no rows" })).toBe(false);
  expect(isTransient(null)).toBe(false);
});

test("a passing failure is retried, a real one is reported at once", async () => {
  let calls = 0;
  const flaky = await withRetry(async () => (++calls < 3 ? { data: null, error: { message: "fetch failed" } } : { data: 7, error: null }), { delayMs: 1 });
  expect(flaky).toMatchObject({ data: 7, error: null, attempts: 3 });

  calls = 0;
  const bad = await withRetry(async () => (calls++, { data: null, error: { code: "23514", message: "bad" } }), { delayMs: 1 });
  expect(bad.error).toBeTruthy();
  expect(calls).toBe(1);
});

test("a refused address is final, a mail server problem is not", () => {
  expect(isPermanentMailError({ code: "EENVELOPE", command: "RCPT TO", responseCode: 550 })).toBe(true);
  expect(isPermanentMailError({ code: "EENVELOPE", command: "RCPT TO", responseCode: 451 })).toBe(false);
  expect(isPermanentMailError({ code: "EAUTH", command: "AUTH PLAIN", responseCode: 535 })).toBe(false);
  expect(isPermanentMailError({ code: "ECONNECTION" })).toBe(false);
});

test("each space threshold acts once on the way up, and again only after a real drop", () => {
  expect(capacityStep(79.9, 0)).toEqual({ level: 0, act: false });
  expect(capacityStep(80, 0)).toEqual({ level: 80, act: true });
  expect(capacityStep(84, 80)).toEqual({ level: 80, act: false });
  expect(capacityStep(78, 80)).toEqual({ level: 80, act: false }); // hovering around the line
  expect(capacityStep(91, 80)).toEqual({ level: 90, act: true });
  expect(capacityStep(97, 0)).toEqual({ level: 95, act: true });
  expect(capacityStep(60, 95)).toEqual({ level: 0, act: false });
});

test("the backup says who wrote every message", () => {
  expect(writtenBy("reply", "Dana", "Noa")).toBe("Dana");
  expect(writtenBy("requester_reply", null, "Noa")).toBe("Noa");
  expect(writtenBy("reopen", null, "Noa")).toBe("Noa");
  expect(writtenBy("note", null, "Noa")).toBe("המערכת");
  expect(writtenBy("reply", null, "Noa")).toBe("משתמש שהוסר");
});

test("a conversation too long for one Excel cell continues in the next, with nothing dropped", () => {
  expect(conversationCells([])).toEqual([]);
  expect(conversationCells(["aaaa", "bbbb", "cccc"], 10)).toEqual(["aaaa\n\nbbbb", "cccc"]);
});

test("backup statistics count openings and closings where they happened", () => {
  const base: StatTicket = {
    created_at: "2026-11-30T21:59:00Z", closed_at: null, status: "new", urgency: "normal", category: "printer",
    team_name: "Desk", closed_team_name: null, closed_handler: null, handling_hours: null, total_hours: null, sla_met: null, rating: null,
  };
  const s = new ExportStats();
  s.add(base);
  s.add({ ...base, status: "resolved", closed_at: "2026-11-30T22:30:00Z", team_name: "Field", closed_team_name: "Desk", closed_handler: "A", handling_hours: 2, total_hours: 3, sla_met: true, rating: 5 });
  s.add({ ...base, status: "resolved", urgency: "critical", closed_at: "2026-12-05T10:00:00Z", closed_handler: "A", handling_hours: 4, total_hours: 6, sla_met: false });
  s.add({ ...base, status: "cancelled", closed_at: "2026-12-05T10:00:00Z", handling_hours: 9 });

  expect(s.totals()).toEqual([4, 1, 2, 1, 3, 50, 5, 1]);
  expect(s.overview()).toMatchObject({ opened: 4, resolved: 2, cancelled: 1, total: 4.5, first: base.created_at });
  expect(s.rows("handler").map((r) => r[0])).toEqual(["A", "ללא גורם מטפל"]);
  expect(s.rows("team").find((r) => r[0] === "Field")).toEqual(["Field", 1, 0, 0, 0, null, null, null, 0]);
});
