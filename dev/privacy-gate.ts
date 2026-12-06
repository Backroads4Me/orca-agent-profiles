// The privacy gate core.
//
// The plugin ships to anyone, so no committed file may identify the machine it was
// written on: not its owner, its account, its host name, its home directory, a bot's
// name, a bot folder under the Orca data directory, a model id, or a secret.
//
// Two things keep the gate honest and self-clean:
//
//   - Host facts are derived at run time from the environment and from the generated
//     team files in `local/`, never from a committed list.
//   - Every forbidden literal this file has to carry is assembled from code points,
//     so neither the raw scan nor the normalised scan reconstructs it from the rule
//     definition itself. Tests build their fixtures the same way.
//
// The file list is `git ls-files` plus the non-ignored working-tree files, so a
// violation cannot hide in an untracked file or in a file type the scan does not
// know. Binary content is detected by a NUL byte, not by extension.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join } from "node:path";

/** What a rule matched, with the file and the line it matched on. */
export type Finding = { file: string; line: number; rule: string; via: "line" | "text" };

export type Rule = {
  name: string;
  pattern: RegExp;
  scope: "identity" | "secret";
  /** The folds this rule may run under. Secrets are matched on raw lines only. */
  folds: Fold[];
};

/** The facts that identify this machine. Supplied by the caller so tests can inject their own. */
export type HostFacts = {
  account: string;
  host: string;
  home: string;
  /** Model values read from the generated team files. */
  models: string[];
};

/**
 * Assemble a forbidden literal from code points.
 *
 * A literal written out here, or as adjacent fragments joined at run time, would be
 * reconstructed by the normalised scan and the gate would fail on its own source.
 * Code points survive both scans because no separator is removed to form a word.
 */
export function chars(...codePoints: number[]): string {
  return String.fromCodePoint(...codePoints);
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * A path-shaped literal that matches in any spelling: forward or back slash, single or
 * doubled. It is anchored so a longer word is not caught, and it never requires a
 * trailing separator, so a root at the end of a line still matches.
 */
function pathRe(literal: string): RegExp {
  const body = escapeRe(literal).replace(/\//g, String.raw`[/\\]{1,2}`);
  return new RegExp(String.raw`(?<![\w~.-])${body}(?![\w-])`, "i");
}

/** A bare word that must match whole and case-insensitively, but never inside a longer word. */
function wordRe(word: string): RegExp {
  return new RegExp(String.raw`\b${escapeRe(word)}\b`, "i");
}

/** A rule over a path-shaped literal: matched on raw lines and the spelling fold only. */
function pathRule(name: string, literal: string): Rule {
  return { name, pattern: pathRe(literal), scope: "identity", folds: ["spelling"] };
}

/** A rule over a whole word: matched on raw lines and under both folds. */
function wordRule(name: string, word: string): Rule {
  return { name, pattern: wordRe(word), scope: "identity", folds: ["spelling", "seams"] };
}

// The bot's name, the two home-directory roots, and the bot folder under the Orca
// data directory. Assembled from code points: see chars().
const BOT_NAME = chars(114, 117, 115, 116, 121);
const HOME_UNIX = chars(47, 104, 111, 109, 101);
const HOME_MAC = chars(47, 85, 115, 101, 114, 115);
const HOME_WINDOWS = chars(67, 58, 47, 85, 115, 101, 114, 115);
const BOT_FOLDER = chars(126, 47, 46, 111, 114, 99, 97, 47, 98, 111, 116, 115);

/**
 * Identity rules. Each has a positive and a negative case in tests/privacy.test.ts;
 * a rule with no failing test is not implemented.
 */
export function identityRules(facts: HostFacts): Rule[] {
  const rules: Rule[] = [
    wordRule("bot name", BOT_NAME),
    // Anchored at a line edge or a separator, and never requiring a trailing one, so a
    // root at the end of a line still matches while a longer word that starts with the
    // same letters does not.
    pathRule("unix home path", HOME_UNIX),
    pathRule("macOS home path", HOME_MAC),
    pathRule("windows home path", HOME_WINDOWS),
    pathRule("bot folder path", BOT_FOLDER),
    pathRule("home directory", facts.home),
  ];

  // Amendment 41: bounded and case-insensitive. An unbounded account name also matches
  // the tail of ordinary words like `tested` and `listed`, which would fail every slice
  // until the gate got loosened. The bounds still catch the name written in prose.
  if (facts.account.length >= 3) {
    rules.push(wordRule("account name", facts.account));
  }
  if (facts.host.length >= 3 && facts.host.toLowerCase() !== "localhost") {
    rules.push(wordRule("host name", facts.host));
  }
  for (const model of facts.models) {
    if (model.length >= 3) {
      rules.push(wordRule("model id", model));
    }
  }
  return rules;
}

/**
 * Secret rules. These read the shape of a value, so they run on raw lines only: the
 * normalisation that joins split names destroys the structure these depend on.
 */
export const SECRET_RULES: Rule[] = [
  {
    name: "private key",
    scope: "secret",
    folds: [],
    // A PEM private key block. The marker is assembled from code points so this file
    // never carries a line a key scanner would flag.
    pattern: new RegExp(chars(45, 45, 45, 45, 45) + "BEGIN [A-Z ]*" + chars(80, 82, 73, 86, 65, 84, 69) + " KEY" + chars(45, 45, 45, 45, 45)),
  },
  {
    // Each issuer's prefix with the separator it really prints (`sk-`, `sk_live_`,
    // `ghp_`, `xoxb-`, `ya29.`), or a fixed-length body where the issuer uses no
    // separator (`AKIA`, `AIza`). A bare prefix followed by any long word would also
    // match camelCase identifiers such as `skipEmptyWhenToUse`, which the plugin's own
    // schema is full of.
    name: "api token",
    scope: "secret",
    folds: [],
    pattern: new RegExp(
      [
        String.raw`\bsk-[A-Za-z0-9_-]{16,}`,
        String.raw`\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}`,
        String.raw`\bgh[pousr]_[A-Za-z0-9]{20,}`,
        String.raw`\bgithub_pat_[A-Za-z0-9_]{20,}`,
        String.raw`\bxox[abprs]-[A-Za-z0-9-]{10,}`,
        String.raw`\bAKIA[0-9A-Z]{16}\b`,
        String.raw`\bAIza[0-9A-Za-z_-]{35}`,
        String.raw`\bya29\.[0-9A-Za-z_-]{20,}`,
      ].join("|"),
    ),
  },
  {
    name: "credential pair",
    scope: "secret",
    folds: [],
    pattern: new RegExp(
      String.raw`\b(password|passwd|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|bearer)\b["']?\s*[:=]\s*["']?[A-Za-z0-9+/_=-]{12,}`,
      "i",
    ),
  },
  {
    name: "ipv4 address",
    scope: "secret",
    folds: [],
    pattern: new RegExp(String.raw`\b\d{1,3}(?:\.\d{1,3}){3}\b`),
  },
  {
    // Userinfo in a URL authority, a user and an optional password between the
    // scheme's `//` and an at sign, carries an account and often a password. Only the
    // authority counts: an at sign after the first `/`, `?` or `#` belongs to the path
    // or query, as in a registry URL for a scoped package, and is not a credential.
    name: "url credentials",
    scope: "secret",
    folds: [],
    pattern: new RegExp(String.raw`\b[A-Za-z][A-Za-z0-9+.-]*://[^\s/?#@]+@`),
  },
  {
    // A local part, an at sign and a host. A host with no dot is a valid ssh target, so
    // the domain needs no dot, and a path after the host, as in an `ssh://` URL, still
    // leaves a target. The first host label must hold a letter, so a pinned package
    // spec (a name, an at sign, a version) is not read as an address; an IP host is the
    // ipv4 rule's to catch. The match may not stop inside a longer word.
    name: "email or ssh target",
    scope: "secret",
    folds: [],
    pattern: new RegExp(
      String.raw`\b[A-Za-z0-9._%+-]+@(?=[A-Za-z0-9-]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*(?![\w-])`,
    ),
  },
];

/**
 * Two folds, because the tricks that hide a name differ from the tricks that hide a
 * path, and one fold that does both invents matches it should not.
 *
 * `spelling` folds backslash runs to a single slash, collapses doubled slashes, and
 * removes a backslash line continuation. That is what catches a drive-rooted path
 * written with either slash, or with each of them doubled. It keeps every line break,
 * so a slash never appears where the source had none.
 *
 * `seams` additionally removes the joints of adjacent string literals (`"a" + "b"`,
 * a backtick, a `+` between quotes) and line breaks, which is how a word gets split
 * across lines. Only word-shaped rules run on this fold: joining lines can put a `/`
 * in front of an ordinary word, so path rules are matched on `spelling` alone.
 */
export type Fold = "spelling" | "seams";

/** Normalised text with, for each character, the source line it came from. */
export type Normalised = { text: string; lineAt: number[] };

export function normalise(text: string, fold: Fold): Normalised {
  const out: string[] = [];
  const lineAt: number[] = [];
  let line = 1;
  let index = 0;

  const emit = (char: string): void => {
    if (char === "/" && out[out.length - 1] === "/") return;
    out.push(char);
    lineAt.push(line);
  };

  while (index < text.length) {
    const char = text[index]!;

    if (char === "\n") {
      line += 1;
      index += 1;
      if (fold === "seams") continue;
      emit("\n");
      continue;
    }

    if (char === "\\") {
      // Consume the run. A run holding a newline is a line continuation and joins the
      // two lines; any other run is a path separator in some spelling of one.
      let end = index;
      let crossedNewline = false;
      while (end < text.length && (text[end] === "\\" || text[end] === "\r" || text[end] === "\n")) {
        if (text[end] === "\n") line += 1;
        if (text[end] !== "\\") crossedNewline = true;
        end += 1;
      }
      if (!crossedNewline) emit("/");
      index = end;
      continue;
    }

    if (fold === "seams" && (char === '"' || char === "'" || char === "`" || char === "+" || /\s/.test(char))) {
      index += 1;
      continue;
    }

    emit(char);
    index += 1;
  }

  return { text: out.join(""), lineAt };
}

/**
 * Every finding in one file's text: identity and secret rules on each raw line, then
 * the identity rules again under each fold they allow, so a name that is split rather
 * than written is still found. Binary content is skipped on a NUL byte, not an
 * extension.
 */
export function scanText(file: string, text: string, rules: Rule[]): Finding[] {
  if (text.includes("\0")) return []; // Binary content carries no name to find.
  const findings: Finding[] = [];
  const identity = rules.filter((rule) => rule.scope === "identity");
  const secret = rules.filter((rule) => rule.scope === "secret");

  const lines = text.split(/\r?\n/);
  for (const [offset, line] of lines.entries()) {
    for (const rule of [...identity, ...secret]) {
      if (rule.pattern.test(line)) findings.push({ file, line: offset + 1, rule: rule.name, via: "line" });
    }
  }

  for (const fold of ["spelling", "seams"] as const) {
    const folded = normalise(text, fold);
    for (const rule of identity.filter((each) => each.folds.includes(fold))) {
      for (const match of folded.text.matchAll(globalOf(rule.pattern))) {
        findings.push({ file, line: folded.lineAt[match.index] ?? 1, rule: rule.name, via: "text" });
      }
    }
  }

  return findings;
}

/** The same pattern with `g`, which matchAll requires. */
function globalOf(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
}

/** Read the host facts: the environment, and the model values the generated team files carry. */
export function readHostFacts(repoRoot: string, localDir = join(repoRoot, "local")): HostFacts {
  const account = process.env["USER"] || process.env["USERNAME"] || userInfo().username;
  return { account, host: hostname(), home: homedir(), models: modelValues(localDir) };
}

/**
 * Every `model` string in the generated team files, read from disk.
 *
 * `local/` is git-ignored by design: it holds the team generated from this machine.
 * So these files are read from the file system and never from `git ls-files`, which
 * could not list them.
 */
export function modelValues(localDir: string): string[] {
  if (!existsSync(localDir)) return [];
  const found = new Set<string>();
  for (const entry of readdirSync(localDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".team.json")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(join(localDir, entry.name), "utf8")) as unknown;
    } catch {
      continue;
    }
    for (const value of collectModels(parsed)) found.add(value);
  }
  return [...found].sort();
}

function collectModels(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const entry of node) collectModels(entry, found);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "model" && typeof value === "string" && value.trim() !== "") found.push(value);
      else collectModels(value, found);
    }
  }
  return found;
}

/**
 * The files the gate reads: everything git tracks, plus the working-tree files git
 * is not ignoring. A violation in an untracked-but-not-ignored file still ships the
 * moment someone commits it, so it is a violation now.
 */
export function collectFiles(repoRoot: string): string[] {
  const listed = (args: string[]): string[] =>
    execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" })
      .split("\0")
      .filter((file) => file.length > 0);
  const tracked = listed(["ls-files", "-z"]);
  const untracked = listed(["ls-files", "-z", "--others", "--exclude-standard"]);
  return [...new Set([...tracked, ...untracked])].sort();
}

/** The repository's own rules text names the forbidden words in order to forbid them. */
export const IDENTITY_EXEMPT = ["AGENTS.md"];

/** Run the gate over a file list. `localDir` is injectable so a test can supply its own. */
export function scanRepo(options: {
  repoRoot: string;
  files?: string[];
  localDir?: string;
  facts?: HostFacts;
}): Finding[] {
  const files = options.files ?? collectFiles(options.repoRoot);
  const facts = options.facts ?? readHostFacts(options.repoRoot, options.localDir);
  const rules = [...identityRules(facts), ...SECRET_RULES];
  const findings: Finding[] = [];
  for (const file of files) {
    if (IDENTITY_EXEMPT.includes(file)) {
      findings.push(...scanReadFile(options.repoRoot, file, SECRET_RULES));
      continue;
    }
    findings.push(...scanReadFile(options.repoRoot, file, rules));
  }
  return findings;
}

function scanReadFile(repoRoot: string, file: string, rules: Rule[]): Finding[] {
  let text: string;
  try {
    text = readFileSync(join(repoRoot, file), "latin1");
  } catch {
    return [];
  }
  return scanText(file, text, rules);
}

/** A finding rendered for an assertion message or a terminal. */
export function describe(finding: Finding): string {
  return `${finding.file}:${finding.line} ${finding.rule} (${finding.via})`;
}
