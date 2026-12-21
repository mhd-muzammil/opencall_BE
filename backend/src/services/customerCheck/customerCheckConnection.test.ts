import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PoolClient } from "pg";
import { attempt, createLane, withReadOnlyConnection } from "./customerCheckConnection.js";

const mocks = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn(), release: vi.fn() }));

vi.mock("../../config/database.js", () => ({ pool: { connect: mocks.connect } }));

const client = { query: mocks.query, release: mocks.release } as unknown as PoolClient;
const statements = (): string[] => mocks.query.mock.calls.map(([sql]) => String(sql));
const timedOut = () => Object.assign(new Error("canceling statement"), { code: "57014" });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.connect.mockResolvedValue(client);
  mocks.query.mockResolvedValue({ rows: [] });
});

describe("withReadOnlyConnection", () => {
  it("runs in a read-only transaction with a time limit and gives the connection back", async () => {
    await expect(withReadOnlyConnection(8_000, async () => "done")).resolves.toBe("done");
    expect(statements()).toEqual([
      "BEGIN READ ONLY",
      "SET LOCAL statement_timeout = 8000",
      "COMMIT",
    ]);
    expect(mocks.release.mock.calls).toEqual([[false]]);
  });

  it("rolls back and gives the connection back when the work fails", async () => {
    const failure = new Error("boom");
    await expect(
      withReadOnlyConnection(8_000, () => Promise.reject(failure)),
    ).rejects.toBe(failure);
    expect(statements().at(-1)).toBe("ROLLBACK");
    expect(mocks.release.mock.calls).toEqual([[false]]);
  });

  it("throws the connection away when it cannot even roll back", async () => {
    mocks.query.mockImplementation((sql: string) =>
      sql === "ROLLBACK" ? Promise.reject(new Error("gone")) : Promise.resolve({ rows: [] }),
    );
    await expect(
      withReadOnlyConnection(8_000, () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    expect(mocks.release.mock.calls).toEqual([[true]]);
  });

  it("tells the user to try again when a statement ran out of time", async () => {
    await expect(
      withReadOnlyConnection(8_000, () => Promise.reject(timedOut())),
    ).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe("attempt", () => {
  it("keeps the transaction alive when one part fails", async () => {
    const failure = new Error("no such table");
    await expect(attempt(client, () => Promise.reject(failure))).resolves.toEqual({
      ok: false,
      error: failure,
    });
    expect(statements()).toEqual(["SAVEPOINT part", "ROLLBACK TO SAVEPOINT part"]);
  });

  it("returns the value of a part that worked", async () => {
    await expect(attempt(client, async () => 7)).resolves.toEqual({ ok: true, value: 7 });
    expect(statements()).toEqual(["SAVEPOINT part", "RELEASE SAVEPOINT part"]);
  });
});

describe("createLane", () => {
  it("lets only so many jobs run at once, and lets the next one in after a failure too", async () => {
    const lane = createLane(2);
    let running = 0;
    let most = 0;
    const job = (fails: boolean) => async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      if (fails) {
        throw new Error("failed");
      }
      return "ok";
    };
    const results = await Promise.allSettled(
      [true, false, true, false, false].map((fails) => lane(job(fails))),
    );
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "fulfilled",
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    expect(most).toBe(2);
    await expect(lane(async () => "still open")).resolves.toBe("still open");
  });
});
