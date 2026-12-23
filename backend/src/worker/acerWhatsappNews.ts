import type { ClientBase } from "pg";
import type { Page } from "playwright";
import {
  keepAcerMessages,
  markAcerDeleted,
  newestAcerKept,
  reportAcerGroups,
} from "../services/acerWhatsapp/acerWhatsappStore.js";
import { readGroups, type GroupToRead, type GroupsRead } from "./whatsappWeb.js";

/**
 * The Acer group, read by the Wipro reader in the same look at WhatsApp Web, so that no second
 * WhatsApp has to be linked (asked for on 22 Dec 2026). Its messages go to tables of their own,
 * where the API makes Acer calls of them (services/acerWhatsapp/acerWhatsappJob.ts).
 *
 * The Wipro groups are read as they were before, in a look of their own, and the Wipro code is
 * handed only them. The Acer group is read in a second look, and nothing that goes wrong with it
 * reaches the Wipro code: a chat that cannot be read, or a message that cannot be kept, is said
 * in the log, no more.
 *
 *   ACER_GROUPS   the Acer groups' names, comma separated. Default "Renderways- Acer";
 *                 set it empty to read none.
 */

const SECOND = 1_000;
const HOUR = 60 * 60 * SECOND;
/** The first time, so far back: the cases of today and yesterday. */
const FIRST_READ = 24 * HOUR;

const ACER_GROUPS = (process.env.ACER_GROUPS ?? "Renderways- Acer")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

export type GroupReader = (
  page: Page,
  wanted: readonly GroupToRead[],
) => Promise<GroupsRead | { problem: string }>;

/** As WhatsApp Web matches a group's name: spacing and case are forgiven. */
const key = (name: string): string => name.replace(/\s+/g, "").toLowerCase();

/**
 * A reader of groups that reads the Acer groups too. Decided now and kept, like the Wipro
 * groups' own reach: how far back the Acer group is read.
 */
export async function readingAcerToo(
  db: ClientBase,
  wiproGroups: readonly string[],
  log: (message: string) => void,
  read: GroupReader = readGroups,
  acerGroups: readonly string[] = ACER_GROUPS,
): Promise<GroupReader> {
  // A Wipro group is never taken from the Wipro tab.
  const groups = acerGroups.filter((name) => !wiproGroups.some((wipro) => key(wipro) === key(name)));
  if (groups.length === 0) {
    return read;
  }
  let since = Date.now() - FIRST_READ;
  try {
    const newest = await newestAcerKept(db);
    if (newest) {
      // Further back when the reader was away for longer.
      since = Math.min(since, newest.getTime() - 2 * HOUR);
    }
  } catch (error) {
    log(`Acer group: ${messageOf(error)}`);
  }
  const acerWanted = groups.map((name) => ({ name, since: Math.floor(since / SECOND) }));
  const isAcer = (name: string) => groups.includes(name);
  /** Every message as it was last kept, by id. */
  const given = new Map<string, string>();
  let lastProblem = "";

  return async (page, wanted) => {
    // The Wipro groups are read on their own, exactly as before the Acer group was added, so
    // nothing that goes wrong with the Acer chat can stop them.
    const seen = await read(page, wanted);
    if ("problem" in seen) {
      return seen;
    }
    try {
      const acerSeen = await read(page, acerWanted);
      if ("problem" in acerSeen) {
        throw new Error(`not read: ${acerSeen.problem}`);
      }
      const acer = acerSeen.groups.filter(({ name }) => isAcer(name));
      const news = acer
        .flatMap(({ messages }) => messages)
        .filter((message) => given.get(message.id) !== JSON.stringify(message));
      const saved = await keepAcerMessages(db, news);
      for (const message of news) {
        given.set(message.id, JSON.stringify(message));
      }
      await markAcerDeleted(db, acer.flatMap(({ deleted }) => deleted));
      await reportAcerGroups(db, acer.map(({ name, isFound }) => ({ name, isFound })));
      if (saved > 0) {
        log(`Acer group: ${saved} new or changed messages`);
      }
      lastProblem = "";
    } catch (error) {
      // Said once, not every half minute.
      const problem = messageOf(error);
      if (problem !== lastProblem) {
        log(`Acer group: messages not kept: ${problem}`);
      }
      lastProblem = problem;
    }
    // Only what was asked for: an Acer group is never handed to the Wipro code.
    return { ...seen, groups: seen.groups.filter(({ name }) => !isAcer(name)) };
  };
}

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 300);
