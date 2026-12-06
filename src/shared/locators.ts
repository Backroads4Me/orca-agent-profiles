// Shape builders for the locator classes: paths, email and ssh targets, IPv4 and URL
// userinfo. These are patterns, not rules. Each consumer builds its own rules from
// them, at its own tier and in its own claim order, because the two consumers answer
// different questions (amendment 64, D45):
//
//   - the export scrubber asks whether an owner's export carries their identity. Only
//     exact host facts (the owner's home, the bot folder) can decide that from text,
//     so those block; the generic shapes are `possible` findings.
//   - the privacy gate asks whether a publishable repository identifies its developer.
//     It runs unattended over files a developer can reword, so every shape blocks
//     there, and it also scans folded text a developer or an agent split on purpose.
//
// Browser-safe: this module imports only `secret-rules.ts`, which imports nothing.
// Forbidden literals are assembled from code points: see chars().

import { chars, escapeRe } from "./secret-rules.ts";

/** The rest of a path after a matched root: anything up to whitespace or a quote. */
const PATH_TAIL = String.raw`[^\s"'\x60<>|]*`;

/**
 * A path-shaped literal that matches in any spelling: forward or back slash, single or
 * doubled. It is anchored so a longer word is not caught, and it never requires a
 * trailing separator, so a root at the end of a line still matches. The match runs on
 * to the end of the path, so the whole path is one span.
 */
export function pathRe(literal: string): RegExp {
  const body = escapeRe(literal).replace(/\//g, String.raw`[/\\]{1,2}`);
  return new RegExp(String.raw`(?<![\w~.-])(?<root>${body})(?![\w-])${PATH_TAIL}`, "i");
}

/**
 * A generic account root followed by an account segment, in any slash spelling. A bare
 * root, a `{id}` route or a drive root followed by an elision names nobody. The drive
 * lookbehind keeps a root from matching the tail of a drive-rooted path, so a windows
 * home path is never also a macOS one.
 */
function accountRootRe(root: string, flags: string, onAnyDrive = false): RegExp {
  const drive = onAnyDrive ? "[A-Za-z]:" : "";
  const body = drive + escapeRe(root).replace(/\//g, String.raw`[/\\]{1,2}`);
  const notADriveTail = String.raw`(?<!(?:^|[^\w])[A-Za-z]:)`;
  return new RegExp(String.raw`(?<![\w~.-])${notADriveTail}(?<root>${body}[/\\]{1,2}[A-Za-z0-9][\w.-]*)${PATH_TAIL}`, flags);
}

/** The profile folder on any drive letter, case-insensitive as windows spells it. */
export function windowsHomeRe(): RegExp {
  return accountRootRe(chars(47, 85, 115, 101, 114, 115), "i", true);
}

/** The macOS account root plus an account segment, case-sensitive as macOS spells it. */
export function macHomeRe(): RegExp {
  return accountRootRe(chars(47, 85, 115, 101, 114, 115), "");
}

/** The unix account root plus an account segment, case-sensitive. */
export function unixHomeRe(): RegExp {
  return accountRootRe(chars(47, 104, 111, 109, 101), "");
}

/** The bot folder under the Orca root, in its tilde form: see chars(). */
export function botFolderLiteral(): string {
  return chars(126, 47, 46, 111, 114, 99, 97, 47, 98, 111, 116, 115);
}

/**
 * The bots subfolder under any Orca folder root, not just the tilde form. Only a word
 * character, dot or dash before the Orca folder's dot is excluded, so a word that
 * merely ends in the folder's name is not read as one. With `segment`, a bot's own
 * folder must follow (`.../bots/<name>`), which is the exact host fact the scrubber
 * blocks on; without it the folder itself matches, which is the gate's reading.
 */
export function botFolderPathRe(segment: boolean): RegExp {
  const after = segment ? String.raw`[/\\]{1,2}[A-Za-z0-9][\w.-]*` : String.raw`(?![\w])`;
  return new RegExp(
    String.raw`(?<![\w.-])(?<root>` +
      escapeRe(chars(46, 111, 114, 99, 97)) +
      String.raw`[/\\]{1,2}` +
      escapeRe(chars(98, 111, 116, 115)) +
      after +
      `)${PATH_TAIL}`,
    "i",
  );
}

/**
 * A local part, an at sign and a host. A host with no dot is a valid ssh target, so the
 * domain needs no dot. The first host label must hold a letter, so a pinned package
 * spec (a name, an at sign, a version) is not read as an address; an IP host is the
 * IPv4 shape's. The match may not stop inside a longer word.
 */
export function emailOrSshRe(): RegExp {
  return new RegExp(
    String.raw`\b[A-Za-z0-9._%+-]+@(?=[A-Za-z0-9-]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*(?![\w-])`,
  );
}

/** An octet, 0 to 255, with no leading zero that would make it another number. */
const OCTET = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)`;

/**
 * Four octets of 0 to 255, standing alone: not inside a longer dotted run and not glued
 * to a word. A four-part version of small numbers has the same shape; text cannot tell
 * them apart, which is why the scrubber reports this shape as `possible`.
 */
export function ipv4Re(): RegExp {
  return new RegExp(String.raw`(?<![\w.-])${OCTET}(?:\.${OCTET}){3}(?![\w-]|\.\d)`);
}

/** Userinfo in a URL authority, between the scheme's `//` and an at sign. */
export function urlUserinfoRe(): RegExp {
  return new RegExp(String.raw`\b[A-Za-z][A-Za-z0-9+.-]*://[^\s/?#@]+@`);
}

/** A bare word that must match whole and case-insensitively, never inside a longer word. */
export function wordRe(word: string): RegExp {
  return new RegExp(String.raw`\b${escapeRe(word)}\b`, "i");
}
