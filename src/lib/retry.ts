/** Which failures are worth another try, and a small helper that tries again. No server-only imports: unit-tested. */

type DbError = { code?: string | null; message?: string; status?: number | string; statusCode?: number | string };

/**
 * True when the same call may well succeed a moment later: no connection, a timeout, an overloaded or
 * restarting database. False when it would only fail the same way again (bad data, missing permission).
 */
export function isTransient(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as DbError;
  const code = e.code ?? "";
  // Postgres: 08 connection, 40 conflict between transactions, 53 out of resources, 57 shutting down or cancelled.
  if (/^(08|40|53|57)...$/.test(code)) return true;
  // PostgREST: cannot reach the database, or timed out waiting for a connection.
  if (/^PGRST00[0-3]$/.test(code)) return true;
  if (Number(e.statusCode ?? e.status) >= 500) return true;
  // The request never got an answer (the client reports these without a database code).
  return !/^([0-9A-Z]{5}|PGRST\d+)$/.test(code)
    && /fetch failed|failed to fetch|network|timeout|timed out|aborted|ECONN|EAI_AGAIN|socket/i.test(e.message ?? "");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `call` again after a passing failure. Stops after `tries` calls, or when `budgetMs` has passed:
 * a person is waiting for the answer, so a real outage must be reported quickly.
 */
export async function withRetry<R extends { error: unknown }>(
  call: () => PromiseLike<R>,
  { tries = 3, delayMs = 400, budgetMs = 8000 }: { tries?: number; delayMs?: number; budgetMs?: number } = {},
): Promise<R & { attempts: number }> {
  const started = Date.now();
  for (let attempts = 1; ; attempts++) {
    const res = await call();
    if (!res.error || attempts >= tries || !isTransient(res.error) || Date.now() - started > budgetMs) return { ...res, attempts };
    await sleep(delayMs * attempts);
  }
}

/** The receiving server refused this address for good (a typo, a closed mailbox): sending again cannot help. */
export function isPermanentMailError(err: unknown): boolean {
  const e = (err ?? {}) as { responseCode?: number; command?: string; code?: string };
  return (e.code === "EENVELOPE" || e.command === "RCPT TO") && Number(e.responseCode ?? 0) >= 500;
}

/** E-mail tries, counting the first one. The waits between them are in the database (claim_mail): almost three days in all, so a weekend is covered. */
export const MAIL_MAX_ATTEMPTS = 8;
