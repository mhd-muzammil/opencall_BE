import "dotenv/config";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { chromium, type BrowserContext, type Page } from "playwright";
import {
  applyNewRules,
  markDeleted,
  newestKept,
  reportReader,
  saveMessages,
  takeLinkRequest,
} from "../services/wiproCalls/wiproStore.js";
import { readingAcerToo } from "./acerWhatsappNews.js";
import { startWatchdog } from "./jobDeadline.js";
import { askForLinkCode, lookAt, type Screen } from "./whatsappWeb.js";

/**
 * Fills the Wipro tab of the Open Call Report: stays linked to WhatsApp Web, reads the Wipro
 * groups, and puts what is written there in the database. It sends nothing to anybody.
 *
 *   pnpm wipro:worker
 *
 * It is linked to a phone once, from the Wipro tab. The browser profile holds that link, so it
 * lives on a volume (/data); without one the phone has to be linked again after every deploy.
 *
 * Only DATABASE_URL has to be set.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

const GROUPS = (process.env.WIPRO_GROUPS || "Wipro-Bank Project,Wipro-Omega")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
const PROFILE_DIR = process.env.WIPRO_PROFILE_DIR || "/data/wipro-whatsapp";
const WHATSAPP_URL = process.env.WHATSAPP_URL || "https://web.whatsapp.com";

/** So far back messages are read, and further when the reader itself was away for longer. */
const HISTORY = 7 * DAY;
/** The browser is started afresh this often: its memory grows, and WhatsApp updates its page. */
const BROWSER_LIFE = DAY / 2;

const stopping = new AbortController();
process.on("SIGTERM", () => stopping.abort());
process.on("SIGINT", () => stopping.abort());

// Nothing in the browser is waited for without end, but a loop that stops for whatever other
// reason must not look like quiet groups.
const watchdog = startWatchdog({
  maxSilenceMs: 15 * MINUTE,
  onStall: () => {
    log("no progress for 15 minutes, exiting so that the container starts again");
    process.exit(1);
  },
});

async function main(): Promise<void> {
  log(`starting, groups: ${GROUPS.join(", ")}`);
  for (let failures = 0; !stopping.signal.aborted; ) {
    // One connection for everything, the lock included: when it breaks, all of it starts anew.
    const db = new pg.Client({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 15 * SECOND,
      query_timeout: MINUTE,
    });
    // The next query says so too.
    db.on("error", () => undefined);
    let isOnlyReader = false;
    try {
      await db.connect();
      isOnlyReader = await waitToBeOnlyReader(db);
      await applyNewRules(db);
      await runBrowser(db);
      failures = 0;
    } catch (error) {
      if (!stopping.signal.aborted) {
        failures += 1;
        log(`failed: ${messageOf(error)}`);
        if (isOnlyReader) {
          await reportReader(db, { state: "problem", detail: messageOf(error) }).catch(() => undefined);
        }
      }
    }
    void db.end().catch(() => undefined);
    // Less than the five minutes after which the Wipro tab says that the reader is silent.
    await pause(Math.min(failures, 4) * MINUTE);
  }
  log("stopped");
}

/**
 * Two browsers must not use one profile, it would lose the link to the phone. While a new version
 * is deployed the old one still runs for a moment, so the new one waits for it to let go.
 */
async function waitToBeOnlyReader(db: pg.Client): Promise<boolean> {
  for (let isWaiting = false; !stopping.signal.aborted; isWaiting = true) {
    const { rows } = await db.query<{ isFree: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('wipro-whatsapp-reader')) AS "isFree"`,
    );
    if (rows[0]?.isFree) {
      return true;
    }
    if (!isWaiting) {
      log("another reader is running, waiting for it to stop");
    }
    watchdog.beat();
    await pause(5 * SECOND);
  }
  return false;
}

async function runBrowser(db: pg.Client): Promise<void> {
  mkdirSync(PROFILE_DIR, { recursive: true });
  // A browser that was killed leaves these behind, and the next one would refuse to start.
  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
    rmSync(path.join(PROFILE_DIR, name), { force: true });
  }
  await reportReader(db, { state: "starting" });
  const browser = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: true,
    viewport: { width: 1280, height: 900 },
    // A desktop Chrome, not "HeadlessChrome": WhatsApp Web turns the second away.
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    // English, for what whatsappWeb.ts looks for on the page.
    locale: "en-US",
  });
  try {
    await watch(db, browser);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** Does what the screen asks for, until it is time for a fresh browser. */
async function watch(db: pg.Client, browser: BrowserContext): Promise<void> {
  // tsx, which `pnpm wipro:worker` runs, wraps functions in a helper that the page does not have.
  await browser.addInitScript("globalThis.__name ??= (f) => f");
  const page = browser.pages()[0] ?? (await browser.newPage());
  const readNews = await newsReader(db, page);
  const opened = Date.now();
  await open(page);

  let screen: Screen | null = null;
  /** The last time all was as it should be on this screen. */
  let fine = opened;
  /** The number to link, once somebody has asked for it on the Wipro tab. */
  let phone: string | null = null;
  /** Why the last try to link came to nothing. */
  let detail = "";

  while (!stopping.signal.aborted && (screen === "code" || Date.now() - opened < BROWSER_LIFE)) {
    watchdog.beat();
    const seen = await lookAt(page);
    if (seen.screen !== screen) {
      screen = seen.screen;
      fine = Date.now();
      log(`WhatsApp Web: ${screen}`);
    }
    if (screen === "login" || screen === "code") {
      phone = (await takeLinkRequest(db)) ?? phone;
    }

    if (screen === "chats") {
      detail = "";
      const problem = await readNews();
      if (!problem) {
        fine = Date.now();
      } else if (Date.now() - fine > 5 * MINUTE) {
        throw new Error(problem);
      }
    } else if (screen === "login" && phone) {
      await reportReader(db, { state: "linking" });
      try {
        await open(page);
        await askForLinkCode(page, phone);
      } catch (error) {
        detail = messageOf(error);
        log(`no link code: ${detail}`);
        await open(page);
      }
      phone = null;
    } else if (screen === "login") {
      await reportReader(db, { state: "not_linked", detail });
    } else if (screen === "code" && (phone || Date.now() - fine > 10 * MINUTE)) {
      detail = phone ? "" : "The code was not used in time. Ask for a new one.";
      await open(page);
    } else if (screen === "code") {
      const { linkCode } = seen;
      await reportReader(db, linkCode ? { state: "code", linkCode } : { state: "linking" });
    } else {
      await reportReader(db, { state: "starting" });
      if (Date.now() - fine > 10 * MINUTE) {
        const text = await page.locator("body").innerText();
        throw new Error(`WhatsApp Web did not open. ${text.replace(/\s+/g, " ").slice(0, 200)}`.trim());
      }
    }
    await pause(screen === "chats" ? 30 * SECOND : 3 * SECOND);
  }
}

async function open(page: Page): Promise<void> {
  await page.goto(WHATSAPP_URL, { waitUntil: "domcontentloaded", timeout: 90 * SECOND });
}

/**
 * Gives the function that brings the database in line with the groups. It returns what is
 * wrong when the groups cannot be read.
 */
async function newsReader(db: pg.Client, page: Page): Promise<() => Promise<string | null>> {
  // Decided now and kept: after a fresh link WhatsApp brings the older messages in bit by bit,
  // and once the newest is in the database it no longer tells how long the reader was away.
  const newest = await newestKept(db);
  const wanted = GROUPS.map((name) => {
    const start = Date.now() - HISTORY;
    const caughtUp = (newest.get(name)?.getTime() ?? Infinity) - 2 * DAY;
    return { name, since: Math.floor(Math.min(start, caughtUp) / SECOND) };
  });
  /** Every message as it was last given to the database, by id. */
  const given = new Map<string, string>();
  // The Acer group in the same look, kept apart from these (acerWhatsappNews.ts).
  const readAll = await readingAcerToo(db, GROUPS, log);

  return async () => {
    const read = await readAll(page, wanted);
    if ("problem" in read) {
      await reportReader(db, { state: "starting" });
      return read.problem;
    }
    const news = read.groups
      .flatMap(({ messages }) => messages)
      .filter((message) => given.get(message.id) !== JSON.stringify(message));
    const saved = await saveMessages(db, news);
    for (const message of news) {
      given.set(message.id, JSON.stringify(message));
    }
    await markDeleted(db, read.groups.flatMap(({ deleted }) => deleted));
    await reportReader(db, {
      state: "linked",
      phone: read.phone,
      groups: read.groups.map(({ name, isFound }) => ({ name, isFound })),
    });
    if (saved > 0) {
      log(`${saved} new or changed messages`);
    }
    return null;
  };
}

const pause = (ms: number): Promise<void> =>
  sleep(ms, undefined, { signal: stopping.signal }).catch(() => undefined);

const messageOf = (error: unknown): string =>
  // Playwright adds what it was doing, in many lines.
  (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 300);

function log(message: string): void {
  console.log(`[wipro ${new Date().toISOString().replace("T", " ").slice(0, 19)}] ${message}`);
}

await main();
process.exit(0);
