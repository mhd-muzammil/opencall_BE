import type { Page } from "playwright";
import type { GroupMessage } from "../services/wiproCalls/wiproStore.js";

/**
 * WhatsApp Web as the Wipro reader uses it: linking the browser to a phone, once, and reading
 * groups. Nothing here sends a message or opens a chat, so nothing is marked as read either.
 *
 * WhatsApp documents none of this and changes its page when it likes; this fits the page of
 * December 2026. The way to link is the one the payroll's attendance poster uses (whatsapp_poster
 * in the payroll system). The messages are taken from the page's own collections, as the public
 * library whatsapp-web.js does: on the screen long ones are cut short, and to have them there
 * the chat must be opened, which marks them as read.
 *
 * Never waitForFunction: the page forbids eval, which that needs. evaluate is let through.
 */

export type Screen =
  /** Linked. */
  | "chats"
  /** Not linked: a QR code, and the way to link with a phone number. */
  | "login"
  /** Not linked: the code that is to be typed on the phone. */
  | "code"
  | "loading";

const CHATS = '#pane-side, [aria-label="Chat list"], [data-testid="chat-list"], div[role="grid"]';
const LINK_WITH_NUMBER = '[data-testid="link_device_qr_phone_number_link"]';
/** The code itself, and the link to change the number, which stays while the code is renewed. */
const CODE = '[data-link-code], [data-testid="link_device_phone_code_edit_number_link"]';

export async function lookAt(page: Page): Promise<{ screen: Screen; linkCode?: string }> {
  const isSeen = async (selector: string) =>
    (await page.locator(`css=${selector} >> visible=true`).count()) > 0;

  if (await isSeen(CHATS)) return { screen: "chats" };
  if (await isSeen(CODE)) return { screen: "code", linkCode: await readLinkCode(page) };
  return { screen: (await isSeen(LINK_WITH_NUMBER)) ? "login" : "loading" };
}

/** "ABCD-EFGH", or "" while there is none on the page. WhatsApp renews it by itself. */
async function readLinkCode(page: Page): Promise<string> {
  const letters = await page.evaluate(
    () => document.querySelector("[data-link-code]")?.getAttribute("data-link-code") ?? "",
  );
  return letters.replaceAll(",", "").replace(/^(.{4})(.{4})$/, "$1-$2");
}

/** From the login screen to the one with the code. `phone` is all digits, country code first. */
export async function askForLinkCode(page: Page, phone: string): Promise<void> {
  await enterPhoneNumber(page, phone);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  for (let second = 0; second < 30; second += 1) {
    if (await readLinkCode(page)) {
      return;
    }
    await page.waitForTimeout(1_000);
  }
  const reasons = await page
    .locator('[role="dialog"], [role="alert"], #link-device-phone-number-entry-screen-error')
    .allInnerTexts();
  const reason = reasons.join(" ").replace(/\s+/g, " ").trim();
  throw new Error(`WhatsApp gave no code. ${reason}`.trim());
}

export async function enterPhoneNumber(page: Page, phone: string): Promise<void> {
  const box = page.getByRole("textbox", { name: /phone number/i });
  for (let attempt = 1; !(await box.isVisible()); attempt += 1) {
    if (attempt > 3) {
      throw new Error("WhatsApp did not ask for the phone number.");
    }
    // The link does nothing before the page is ready, which it is once the QR code is drawn.
    await page.locator("canvas").first().waitFor({ timeout: 60_000 }).catch(() => undefined);
    await page.locator(LINK_WITH_NUMBER).click({ timeout: 10_000 }).catch(() => undefined);
    await box.waitFor({ timeout: 20_000 }).catch(() => undefined);
  }

  // The box starts with the code of the country the server is in ("+49 "), and takes the country
  // anew from the whole of what is put in its place. The first time the number may end up behind
  // that code instead: on getting the focus the box moves the cursor to its end.
  const digits = async () => (await box.inputValue()).replace(/\D/g, "");
  for (let attempt = 1; (await digits()) !== phone; attempt += 1) {
    if (attempt > 3) {
      throw new Error("WhatsApp did not take the phone number. Check it and try again.");
    }
    await box.fill(`+${phone}`);
    await page.waitForTimeout(500);
  }
}

export interface GroupToRead {
  name: string;
  /** Epoch seconds: nothing older is read. */
  since: number;
}

export interface GroupsRead {
  /** The number that is linked. */
  phone: string;
  groups: {
    name: string;
    isFound: boolean;
    messages: GroupMessage[];
    /** The ids of messages that were deleted. */
    deleted: string[];
  }[];
}

/** `problem` when nothing can be read, which is normal while the page is still opening. */
export function readGroups(
  page: Page,
  groups: readonly GroupToRead[],
): Promise<GroupsRead | { problem: string }> {
  return page.evaluate(readInPage, groups);
}

// ---- Inside the page ---------------------------------------------------------

interface PageMessage {
  id: { id: string; fromMe: boolean };
  type: string;
  /** Epoch seconds. */
  t: number;
  /** What is written; of a picture or a document, a small copy of it. */
  body?: string;
  caption?: string;
  filename?: string;
  notifyName?: string;
  author?: { user: string; server: string };
  senderObj?: { name?: string; pushname?: string; verifiedName?: string };
  quotedStanzaID?: string;
  quotedMsg?: PageMessage;
  /** Which message was deleted, when this one says so. */
  protocolMessageKey?: { id: string };
}

interface PageChat {
  id: { server: string };
  t?: number;
  name?: string;
  formattedTitle?: string;
  msgs: { getModelsArray(): PageMessage[] };
}

/** Runs in WhatsApp's page, so it can use nothing from outside itself. */
async function readInPage(groups: readonly GroupToRead[]): Promise<GroupsRead | { problem: string }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const load = (name: string): any => {
    try {
      return (window as unknown as { require: (name: string) => unknown }).require(name);
    } catch {
      return null;
    }
  };
  const chats: { getModelsArray(): PageChat[] } | undefined = load("WAWebCollections")?.Chat;
  const loader: { loadEarlierMsgs(of: { chat: PageChat }): Promise<unknown[] | undefined> } | null =
    load("WAWebChatLoadMessages");
  if (!chats || !loader) {
    return { problem: "WhatsApp Web has changed: its messages are not where they were." };
  }
  if (load("WAWebSocketModel")?.Socket?.stream === "DISCONNECTED") {
    return { problem: "WhatsApp Web has no connection to WhatsApp." };
  }

  const me = load("WAWebUserPrefsMeUser");
  const written = [
    ...["chat", "hsm", "template_button_reply", "buttons_response", "list_response"],
    ...["interactive_response", "automated_greeting_message"],
  ];
  /** The rest are notices, reactions, stickers and the like. "ciphertext": not decrypted yet. */
  const kinds = [
    ...written,
    ...["interactive", "image", "video", "ptv", "document", "audio", "ptt"],
    ...["location", "vcard", "multi_vcard", "ciphertext"],
  ];
  // The database does not take a NUL character.
  const clean = (text: unknown) => String(text ?? "").replaceAll("\0", "");
  const textOf = ({ type, body, caption, filename }: PageMessage) =>
    clean(written.includes(type) ? body : caption || filename);
  const senderOf = ({ id, author, notifyName, senderObj }: PageMessage) =>
    clean(
      (id.fromMe && me?.getMaybeMeDisplayName?.()) ||
        senderObj?.name ||
        senderObj?.pushname ||
        notifyName ||
        senderObj?.verifiedName ||
        (author?.server === "c.us" ? `+${author.user}` : ""),
    );
  /** Spacing and case are forgiven, no other character is. */
  const key = (name: unknown) => String(name ?? "").replace(/\s+/g, "").toLowerCase();

  const read: GroupsRead["groups"] = [];
  for (const { name, since } of groups) {
    const [chat] = chats
      .getModelsArray()
      .filter((one) => one.id.server === "g.us" && key(one.formattedTitle ?? one.name) === key(name))
      .sort((a, b) => (b.t ?? 0) - (a.t ?? 0));

    // The page keeps the latest messages of a chat at hand, and gets older ones when asked.
    for (let turn = 0; chat && turn < 40; turn += 1) {
      const oldest = Math.min(...chat.msgs.getModelsArray().map(({ t }) => t));
      const older =
        oldest >= since &&
        (await Promise.race([
          loader.loadEarlierMsgs({ chat }),
          new Promise<undefined>((resolve) => setTimeout(resolve, 20_000)),
        ]));
      if (!older || older.length === 0) {
        break;
      }
    }

    const recent = (chat?.msgs.getModelsArray() ?? []).filter(({ t }) => t >= since);
    read.push({
      name,
      isFound: chat !== undefined,
      messages: recent
        .filter(({ type }) => kinds.includes(type))
        .map((message) => ({
          id: message.id.id,
          group: name,
          sender: senderOf(message),
          kind: message.type,
          text: textOf(message),
          quotedId: message.quotedStanzaID ?? null,
          quotedText: message.quotedMsg ? textOf(message.quotedMsg) : "",
          sentAt: message.t,
        })),
      deleted: recent
        .filter(({ type }) => type === "revoked")
        .map(({ id, protocolMessageKey }) => (protocolMessageKey ?? id).id),
    });
  }
  return { phone: String(me?.getMaybeMePnUser?.()?.user ?? ""), groups: read };
}
