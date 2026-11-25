import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JobTimeoutError, startWatchdog, withDeadline } from "./jobDeadline.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("withDeadline", () => {
  it("passes a job that finishes in time straight through", async () => {
    const result = withDeadline(Promise.resolve("done"), 1000, "[wip]");
    await expect(result).resolves.toBe("done");
  });

  it("passes a job's own error through unchanged", async () => {
    const result = withDeadline(Promise.reject(new Error("FieldEZ said no")), 1000, "[wip]");
    await expect(result).rejects.toThrow("FieldEZ said no");
  });

  it("fails a job that never finishes -- the 19 Nov SLA hang", async () => {
    const never = new Promise<never>(() => {});
    const result = withDeadline(never, 20 * 60_000, "[sla]");
    const settled = expect(result).rejects.toBeInstanceOf(JobTimeoutError);
    await vi.advanceTimersByTimeAsync(20 * 60_000 + 1);
    await settled;
    await expect(result).rejects.toThrow("[sla] took longer than 20 min");
  });

  it("does not fail early", async () => {
    let settled = false;
    withDeadline(new Promise<never>(() => {}), 10_000, "[wip]").catch(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
  });

  it("drops a late rejection from an abandoned job instead of crashing the process", async () => {
    let rejectLate!: (error: Error) => void;
    const late = new Promise<never>((_, reject) => {
      rejectLate = reject;
    });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const result = withDeadline(late, 1000, "[sla]");
    const settled = expect(result).rejects.toBeInstanceOf(JobTimeoutError);
    await vi.advanceTimersByTimeAsync(1001);
    await settled;
    rejectLate(new Error("browser closed"));
    await vi.advanceTimersByTimeAsync(0);
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("applies no limit when the limit is zero", async () => {
    await expect(withDeadline(Promise.resolve(1), 0, "[wip]")).resolves.toBe(1);
  });
});

describe("startWatchdog", () => {
  it("stays quiet while the loop keeps beating", async () => {
    const onStall = vi.fn();
    const dog = startWatchdog({ maxSilenceMs: 45 * 60_000, checkEveryMs: 60_000, onStall });
    for (let i = 0; i < 10; i += 1) {
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      dog.beat();
    }
    expect(onStall).not.toHaveBeenCalled();
    dog.stop();
  });

  it("fires once when the loop goes silent past the limit", async () => {
    const onStall = vi.fn();
    const dog = startWatchdog({ maxSilenceMs: 45 * 60_000, checkEveryMs: 60_000, onStall });
    await vi.advanceTimersByTimeAsync(44 * 60_000);
    expect(onStall).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(onStall).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(onStall).toHaveBeenCalledTimes(1);
    dog.stop();
  });
});
