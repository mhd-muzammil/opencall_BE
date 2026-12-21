import type { PoolClient } from "pg";
import { pool } from "../../config/database.js";
import { HttpError } from "../../utils/httpError.js";

/**
 * Database access for the Customer Check Status page, kept small on purpose. The API's pool
 * is shared by every page, so a slow read that takes all of it makes unrelated pages fail.
 * Here each read holds one connection, can only read, gives up on a slow statement, and only
 * a few run at once.
 */

/** Lets `size` jobs run at once; the rest wait, without a connection. */
export function createLane(size: number): <T>(job: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (job) => {
    if (running < size) {
      running += 1;
    } else {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        running -= 1;
      }
    }
  };
}

/** Postgres's code for a statement that ran past statement_timeout. */
const QUERY_CANCELED = "57014";

export function isStatementTimeout(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === QUERY_CANCELED;
}

/** Runs `work` on one read-only connection. No statement may take longer than the timeout. */
export async function withReadOnlyConnection<T>(
  statementTimeoutMs: number,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let unusable = false;
  try {
    await client.query("BEGIN READ ONLY");
    await setStatementTimeout(client, statementTimeoutMs);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {
      unusable = true;
    });
    if (isStatementTimeout(error)) {
      throw new HttpError(503, "This is taking too long right now. Please try again in a minute.");
    }
    throw error;
  } finally {
    client.release(unusable);
  }
}

/** For the rest of the transaction only; the pooled connection keeps its own setting. */
export async function setStatementTimeout(client: PoolClient, ms: number): Promise<void> {
  await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.trunc(ms))}`);
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Runs one part of a page so that its failure costs that part alone. In Postgres a failed
 * statement ends the whole transaction; the savepoint keeps the rest of it alive.
 */
export async function attempt<T>(
  client: PoolClient,
  work: () => Promise<T>,
): Promise<Attempt<T>> {
  await client.query("SAVEPOINT part");
  try {
    const value = await work();
    await client.query("RELEASE SAVEPOINT part");
    return { ok: true, value };
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT part");
    return { ok: false, error };
  }
}
