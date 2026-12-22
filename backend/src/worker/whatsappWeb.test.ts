import type { Page } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readGroups } from "./whatsappWeb.js";

/**
 * readGroups runs inside WhatsApp's page. Here the page is made up: a `window.require` with the
 * few classes it uses, shaped as WhatsApp Web had them in December 2026.
 */

const NOW = 1_797_800_000;

interface Message {
  id: { id: string; fromMe: boolean };
  type: string;
  t: number;
  [field: string]: unknown;
}

let made = 0;
const message = (fields: Partial<Message> & Record<string, unknown> = {}): Message => {
  made += 1;
  return { id: { id: `ID${made}`, fromMe: false }, type: "chat", t: NOW - 100 + made, ...fields };
};

function group(name: string, messages: Message[], more: Record<string, unknown> = {}) {
  const loaded = [...messages];
  return {
    id: { server: "g.us" },
    t: NOW,
    name,
    formattedTitle: name,
    msgs: { getModelsArray: () => loaded },
    /** What the page would load when asked for older messages, 50 at a time. */
    older: [] as Message[],
    loaded,
    ...more,
  };
}

type Chat = ReturnType<typeof group>;

function whatsApp(chats: Chat[], options: { stream?: string; missing?: string[] } = {}) {
  const loadEarlierMsgs = vi.fn(async ({ chat }: { chat: Chat }) => {
    const batch = chat.older.splice(-50);
    chat.loaded.unshift(...batch);
    return batch;
  });
  const classes: Record<string, unknown> = {
    WAWebCollections: { Chat: { getModelsArray: () => chats } },
    WAWebChatLoadMessages: { loadEarlierMsgs },
    WAWebSocketModel: { Socket: { stream: options.stream ?? "CONNECTED" } },
    WAWebUserPrefsMeUser: {
      getMaybeMePnUser: () => ({ user: "919999999999" }),
      getMaybeMeDisplayName: () => "Renderways Desk",
    },
  };
  vi.stubGlobal("window", {
    require: (name: string) => {
      if (options.missing?.includes(name)) {
        throw new Error(`Requiring unknown module "${name}"`);
      }
      return classes[name];
    },
  });
  return { loadEarlierMsgs };
}

/** A page whose evaluate runs the function here, as the browser would run it there. */
const page = {
  evaluate: (work: (arg: unknown) => unknown, arg: unknown) => Promise.resolve(work(arg)),
} as unknown as Page;

const read = async (groups: { name: string; since: number }[]) => {
  const result = await readGroups(page, groups);
  if ("problem" in result) {
    throw new Error(result.problem);
  }
  return result;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readGroups", () => {
  it("reads what is written, by whom, and what it answers", async () => {
    whatsApp([
      group("Wipro-Omega", [
        message({ id: { id: "A", fromMe: false }, body: "Ticket Id : INC-1", senderObj: { name: "Dinesh" } }),
        message({
          body: "done",
          notifyName: "Ravi",
          quotedStanzaID: "A",
          quotedMsg: { id: { id: "A", fromMe: false }, type: "chat", t: 0, body: "Ticket Id : INC-1" },
        }),
        message({ id: { id: "OURS", fromMe: true }, body: "noted" }),
        message({ body: "a NUL \0 in it", author: { user: "919800000001", server: "c.us" } }),
      ]),
    ]);

    const { phone, groups } = await read([{ name: "Wipro-Omega", since: 0 }]);

    expect(phone).toBe("919999999999");
    expect(groups[0]!.messages).toEqual([
      expect.objectContaining({ id: "A", sender: "Dinesh", kind: "chat", text: "Ticket Id : INC-1", quotedId: null }),
      expect.objectContaining({ sender: "Ravi", text: "done", quotedId: "A", quotedText: "Ticket Id : INC-1" }),
      expect.objectContaining({ id: "OURS", sender: "Renderways Desk", text: "noted" }),
      expect.objectContaining({ sender: "+919800000001", text: "a NUL  in it" }),
    ]);
    expect(groups[0]!.messages[0]).toMatchObject({ group: "Wipro-Omega", sentAt: expect.any(Number) });
  });

  it("takes the caption of a picture, not the small copy of it in its body", async () => {
    whatsApp([
      group("Wipro-Omega", [
        message({ type: "image", body: "/9j/4AAQSkZJRg", caption: "Ticket Id : INC-2" }),
        message({ type: "document", body: "/9j/4AAQ", filename: "job sheet.pdf" }),
        message({ type: "interactive", body: "", caption: "Ticket raised: INC-3" }),
        message({ type: "hsm", body: "Ticket INC-4 is assigned" }),
        message({ type: "ciphertext" }),
      ]),
    ]);

    const { groups } = await read([{ name: "Wipro-Omega", since: 0 }]);

    expect(groups[0]!.messages.map(({ kind, text }) => [kind, text])).toEqual([
      ["image", "Ticket Id : INC-2"],
      ["document", "job sheet.pdf"],
      ["interactive", "Ticket raised: INC-3"],
      ["hsm", "Ticket INC-4 is assigned"],
      ["ciphertext", ""],
    ]);
  });

  it("leaves out notices, reactions and stickers, and says which messages were deleted", async () => {
    whatsApp([
      group("Wipro-Omega", [
        message({ type: "gp2", subtype: "add" }),
        message({ type: "e2e_notification" }),
        message({ type: "reaction", body: "👍" }),
        message({ type: "sticker", body: "x" }),
        message({ type: "revoked", id: { id: "NEW", fromMe: false }, protocolMessageKey: { id: "GONE" } }),
        message({ type: "revoked", id: { id: "SAME", fromMe: false } }),
        message({ body: "kept" }),
      ]),
    ]);

    const { groups } = await read([{ name: "Wipro-Omega", since: 0 }]);

    expect(groups[0]!.messages.map(({ text }) => text)).toEqual(["kept"]);
    expect(groups[0]!.deleted).toEqual(["GONE", "SAME"]);
  });

  it("finds a group with other spacing or case, the newest of two, and no other chat", async () => {
    whatsApp([
      group("wipro - omega", [message({ body: "old group" })], { t: NOW - 999 }),
      group("Wipro -Omega", [message({ body: "the group" })]),
      group("Wipro-Omega", [message({ body: "a person, not a group" })], { id: { server: "c.us" } }),
      group("Wipro-Omega 2", [message({ body: "another group" })]),
    ]);

    const { groups } = await read([
      { name: "Wipro-Omega", since: 0 },
      { name: "Wipro-Bank Project", since: 0 },
    ]);

    expect(groups[0]).toMatchObject({ name: "Wipro-Omega", isFound: true });
    expect(groups[0]!.messages.map(({ text }) => text)).toEqual(["the group"]);
    expect(groups[1]).toEqual({ name: "Wipro-Bank Project", isFound: false, messages: [], deleted: [] });
  });

  it("asks for older messages until it has all since the time asked for, and no more", async () => {
    const chat = group("Wipro-Omega", [message({ body: "today", t: NOW })]);
    chat.older = Array.from({ length: 120 }, (_, i) => message({ body: `day ${i}`, t: NOW - (120 - i) * 3600 }));
    const { loadEarlierMsgs } = whatsApp([chat]);

    const { groups } = await read([{ name: "Wipro-Omega", since: NOW - 60 * 3600 }]);

    // One lot of 50 went 50 hours back, the second 100; 60 were asked for.
    expect(loadEarlierMsgs).toHaveBeenCalledTimes(2);
    expect(groups[0]!.messages).toHaveLength(61);
    expect(groups[0]!.messages[0]!.text).toBe("day 60");
  });

  it("stops asking when there is nothing older", async () => {
    const { loadEarlierMsgs } = whatsApp([group("Wipro-Omega", [message({ body: "only one" })])]);

    const { groups } = await read([{ name: "Wipro-Omega", since: 0 }]);

    expect(loadEarlierMsgs).toHaveBeenCalledTimes(1);
    expect(groups[0]!.messages).toHaveLength(1);
  });

  it("says so when the page has no connection or not the classes it needs", async () => {
    whatsApp([group("Wipro-Omega", [message()])], { stream: "DISCONNECTED" });
    await expect(readGroups(page, [{ name: "Wipro-Omega", since: 0 }])).resolves.toEqual({
      problem: "WhatsApp Web has no connection to WhatsApp.",
    });

    whatsApp([], { missing: ["WAWebChatLoadMessages"] });
    await expect(readGroups(page, [{ name: "Wipro-Omega", since: 0 }])).resolves.toEqual({
      problem: "WhatsApp Web has changed: its messages are not where they were.",
    });
  });
});
