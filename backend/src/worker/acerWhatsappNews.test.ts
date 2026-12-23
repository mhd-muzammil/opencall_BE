import type { ClientBase } from "pg";
import type { Page } from "playwright";
import { describe, expect, it, vi } from "vitest";
import type { GroupMessage } from "../services/wiproCalls/wiproStore.js";
import { readingAcerToo, type GroupReader } from "./acerWhatsappNews.js";
import type { GroupsRead } from "./whatsappWeb.js";

const page = {} as Page;
const WIPRO = ["Wipro-Bank Project", "Wipro-Omega"];
const ACER = "Renderways- Acer";

const message = (id: string, group: string, text: string): GroupMessage => ({
  id,
  group,
  sender: "Suresh",
  kind: "chat",
  text,
  quotedId: null,
  quotedText: "",
  sentAt: 1_797_900_000,
});

const seen: GroupsRead = {
  phone: "919876543210",
  groups: [
    { name: "Wipro-Omega", isFound: true, messages: [message("W1", "Wipro-Omega", "Ticket Id : INC-2026-1215-0467")], deleted: ["W0"] },
    { name: ACER, isFound: true, messages: [message("A1", ACER, "1963885C\tSCHOOL\t…")], deleted: ["A0"] },
  ],
};

/** A database that answers as an empty one does, and remembers what it was asked. */
function fakeDb(failOn?: RegExp) {
  const asked: { text: string; values: unknown[] }[] = [];
  const query = vi.fn(async (text: string, values: unknown[] = []) => {
    asked.push({ text, values });
    if (failOn?.test(text)) {
      throw new Error('relation "acer_whatsapp_messages" does not exist');
    }
    if (/MAX\(sent_at\)/.test(text)) {
      return { rows: [{ newest: null }], rowCount: 1 };
    }
    return { rows: [], rowCount: /INSERT INTO acer_whatsapp_messages/.test(text) ? (values[0] as string[]).length : 0 };
  });
  return { db: { query } as unknown as ClientBase, asked };
}

describe("reading the Acer group with the Wipro ones", () => {
  it("hands the Wipro code its own groups only, as before", async () => {
    const read = vi.fn<GroupReader>(async () => seen);
    const { db } = fakeDb();
    const readAll = await readingAcerToo(db, WIPRO, () => undefined, read, [ACER]);

    const wanted = [{ name: "Wipro-Omega", since: 100 }];
    const result = await readAll(page, wanted);

    expect(result).toEqual({ phone: "919876543210", groups: [seen.groups[0]] });
    // The Wipro groups in a look of their own, exactly as asked; then the Acer group, from a day back.
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0]![1]).toEqual(wanted);
    const acer = read.mock.calls[1]![1];
    expect(acer.map(({ name }) => name)).toEqual([ACER]);
    expect(Date.now() / 1000 - acer[0]!.since).toBeGreaterThan(23.9 * 3600);
    expect(Date.now() / 1000 - acer[0]!.since).toBeLessThan(24.1 * 3600);
  });

  it("goes on with the Wipro groups when the Acer chat cannot be read, and says so once", async () => {
    const wipro: GroupsRead = { phone: "919876543210", groups: [seen.groups[0]!] };
    const read = vi.fn<GroupReader>(async (_page, groups) => {
      if (groups.some(({ name }) => name === ACER)) {
        throw new Error("loadEarlierMsgs failed for the chat");
      }
      return wipro;
    });
    const { db, asked } = fakeDb();
    const log = vi.fn();
    const readAll = await readingAcerToo(db, WIPRO, log, read, [ACER]);

    expect(await readAll(page, [{ name: "Wipro-Omega", since: 100 }])).toEqual(wipro);
    expect(await readAll(page, [{ name: "Wipro-Omega", since: 100 }])).toEqual(wipro);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatch(/^Acer group: .*loadEarlierMsgs failed for the chat/);
    expect(asked.some(({ text }) => /INSERT/.test(text))).toBe(false);
  });

  it("goes on with the Wipro groups when WhatsApp Web cannot show the Acer chat yet", async () => {
    const wipro: GroupsRead = { phone: "919876543210", groups: [seen.groups[0]!] };
    const read = vi.fn<GroupReader>(async (_page, groups) =>
      groups.some(({ name }) => name === ACER) ? { problem: "chat list not loaded" } : wipro,
    );
    const { db } = fakeDb();
    const log = vi.fn();
    const readAll = await readingAcerToo(db, WIPRO, log, read, [ACER]);

    expect(await readAll(page, [])).toEqual(wipro);
    expect(log.mock.calls[0]![0]).toMatch(/^Acer group: .*chat list not loaded/);
  });

  it("keeps the Acer messages in their own tables, and never a Wipro one there", async () => {
    const { db, asked } = fakeDb();
    const readAll = await readingAcerToo(db, WIPRO, () => undefined, async () => seen, [ACER]);
    await readAll(page, []);

    const insert = asked.find(({ text }) => /INSERT INTO acer_whatsapp_messages/.test(text));
    expect(insert?.values[0]).toEqual(["A1"]);
    const deleted = asked.find(({ text }) => /UPDATE acer_whatsapp_messages SET deleted_at/.test(text));
    expect(deleted?.values[0]).toEqual(["A0"]);
    expect(asked.some(({ text }) => /wipro_/.test(text))).toBe(false);
  });

  it("gives a message to the database once, until it changes", async () => {
    const { db, asked } = fakeDb();
    const readAll = await readingAcerToo(db, WIPRO, () => undefined, async () => seen, [ACER]);
    await readAll(page, []);
    await readAll(page, []);
    const inserts = () => asked.filter(({ text }) => /INSERT INTO acer_whatsapp_messages/.test(text));
    expect(inserts()).toHaveLength(1);

    const edited: GroupsRead = {
      ...seen,
      groups: [seen.groups[0]!, { ...seen.groups[1]!, messages: [message("A1", ACER, "edited")] }],
    };
    const readEdited = await readingAcerToo(db, WIPRO, () => undefined, async () => edited, [ACER]);
    await readEdited(page, []);
    expect(inserts()).toHaveLength(2);
  });

  it("goes on with the Wipro groups when the Acer messages cannot be kept, and says so once", async () => {
    const { db } = fakeDb(/INSERT INTO acer_whatsapp_messages/);
    const log = vi.fn();
    const readAll = await readingAcerToo(db, WIPRO, log, async () => seen, [ACER]);

    expect(await readAll(page, [])).toEqual({ phone: "919876543210", groups: [seen.groups[0]] });
    expect(await readAll(page, [])).toEqual({ phone: "919876543210", groups: [seen.groups[0]] });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatch(/^Acer group: messages not kept: relation/);
  });

  it("starts even when the Acer tables are not there yet", async () => {
    const { db } = fakeDb(/acer_whatsapp/);
    const log = vi.fn();
    const readAll = await readingAcerToo(db, WIPRO, log, async () => seen, [ACER]);
    expect(await readAll(page, [])).toEqual({ phone: "919876543210", groups: [seen.groups[0]] });
  });

  it("passes on what WhatsApp Web cannot show yet", async () => {
    const { db, asked } = fakeDb();
    const readAll = await readingAcerToo(db, WIPRO, () => undefined, async () => ({ problem: "opening" }), [ACER]);
    expect(await readAll(page, [])).toEqual({ problem: "opening" });
    expect(asked.some(({ text }) => /INSERT/.test(text))).toBe(false);
  });

  it("never takes a Wipro group for an Acer one, and reads none when told none", async () => {
    const read = vi.fn<GroupReader>(async () => seen);
    const { db } = fakeDb();
    expect(await readingAcerToo(db, WIPRO, () => undefined, read, ["wipro - omega"])).toBe(read);
    expect(await readingAcerToo(db, WIPRO, () => undefined, read, [])).toBe(read);
  });
});
