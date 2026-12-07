// The host facts the identity rules are built from, gathered once.
//
// The scrubber's definite rules and the validator's host rules both need to know four things
// about the machine they are running on: the home directory, the bot folder that hangs off
// it, this machine's host name, and the account's user name. The bot folder is not read: it
// is whatever the home directory makes it, so `hostFactRules` derives it from `home` and this
// module never has to agree with it.
//
// What is gathered here is what makes those rules able to fire at all. A rule that is handed
// an empty home directory matches nothing, so a surface that forgot to read one environment
// variable would report a team clean of private locators and let it be exported. Nothing here
// may omit a class quietly: a value that cannot be read is named in `unavailable`, and a
// surface says so rather than reporting silence as cleanliness.
//
// The readings come from the caller rather than from `node:os`, which keeps this module
// browser-safe and lets a test name its own host. The two readings answer `undefined` when
// the system call itself fails; the env fall-backs are what the worker's own reader uses.
import type { ScrubHost } from "./scrubber.ts";

/** The words the status tooltip and the CLI's reports use for a class that could not be read. */
export const IDENTITY_CLASSES = {
  home: "home directory",
  hostName: "host name",
  userName: "user name",
} as const;

/** What the caller can ask the operating system, or fake. */
export type IdentityReadings = {
  hostname(): string | undefined;
  userName(): string | undefined;
};

/** The three classes a scrub or a host-rule pass needs, plus any that could not be read. */
export type IdentityHostFacts = ScrubHost & {
  hostName: string | undefined;
  userName: string | undefined;
  /** The classes that could not be read, in the words `IDENTITY_CLASSES` gives. */
  unavailable: string[];
};

function firstText(...values: (string | undefined)[]): string | undefined {
  for (const value of values) {
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

/**
 * The host facts, from the environment and whatever the caller's system readings answered.
 *
 * A system reading outranks the environment variable for the same fact: `HOSTNAME` and `USER`
 * are what a shell exports, and a shell can be told to lie, while the system call answers for
 * the machine the process is on. The variables are the fall-back for a call that fails.
 */
export function identityHostFacts(
  env: Record<string, string | undefined>,
  readings: IdentityReadings,
): IdentityHostFacts {
  const unavailable: string[] = [];

  const home = env["HOME"] ?? "";
  if (home === "") unavailable.push(IDENTITY_CLASSES.home);

  const hostName = firstText(tryRead(readings.hostname), env["HOSTNAME"], env["COMPUTERNAME"]);
  if (hostName === undefined) unavailable.push(IDENTITY_CLASSES.hostName);

  const userName = firstText(tryRead(readings.userName), env["USER"], env["USERNAME"]);
  if (userName === undefined) unavailable.push(IDENTITY_CLASSES.userName);

  return { home, hostName, userName, unavailable };
}

function tryRead<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
