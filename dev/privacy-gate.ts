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
//
// The gate shares exactly one thing with the export scrubber: the definite credential
// formats in `src/shared/secret-rules.ts` (amendment 64). Its locator rules are its
// own and block, because it runs unattended over text a developer can reword and
// defends against names and paths split or concatenated on purpose; the scrubber
// asks an owner about prose they wrote and does not block on those shapes (D45).

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join } from "node:path";
import { botFolderPathRe, emailOrSshRe, ipv4Re, macHomeRe, pathRe, unixHomeRe, urlUserinfoRe, windowsHomeRe, wordRe } from "../src/shared/locators.ts";
import { chars, matchRules, SECRET_RULES as SHARED_SECRET_RULES, type MatchableRule, type SecretRule } from "../src/shared/secret-rules.ts";

/**
 * What a rule matched, with the file and the line it matched on. `via` is `line` for
 * the raw text and `text` for a folded copy of it.
 */
export type Finding = { file: string; line: number; rule: string; via: "line" | "text" };

export type Rule = {
  name: string;
  pattern: RegExp;
  /**
   * `credential`: a shared definite format, run over whole raw text. `locator`: the
   * gate's own path, address and userinfo shapes, run over whole raw text and, for
   * paths, over the spelling fold. `word`: an identity word, run line by line and
   * under both folds.
   */
  kind: "credential" | "locator" | "word";
  /** `identity` rules are what `AGENTS.md` is exempt from; `everywhere` rules are not. */
  scope: "identity" | "everywhere";
  /** The folds this rule may run under. Credential formats run on the raw text only. */
  folds: Fold[];
  /** A credential format's evidence check, run by `matchRules`. */
  confirm?: SecretRule["confirm"];
};

/** The facts that identify this machine. Supplied by the caller so tests can inject their own. */
export type HostFacts = {
  account: string;
  host: string;
  home: string;
  /** Model values read from the generated team files. */
  models: string[];
};

export { chars };

/** A rule over a whole word: matched on raw lines and under both folds. */
function wordRule(name: string, word: string): Rule {
  return { name, pattern: wordRe(word), kind: "word", scope: "identity", folds: ["spelling", "seams"] };
}

/**
 * The shared credential formats as gate rules, one for one and in the same order,
 * with the same pattern and confirm objects. They read the shape of a value, so they
 * run on the raw text only: the normalisation that joins split names destroys the
 * structure they depend on. The parity test holds this list to `secret-rules.ts`.
 */
export function credentialRules(): Rule[] {
  return SHARED_SECRET_RULES.map((rule) => ({
    name: rule.name,
    pattern: rule.pattern,
    kind: "credential" as const,
    scope: "everywhere" as const,
    folds: [],
    ...(rule.confirm !== undefined ? { confirm: rule.confirm } : {}),
  }));
}

/**
 * The gate's own locator rules, all blocking: the bot folder under any Orca root, the
 * developer's own home, the generic unix, macOS and windows account roots, then URL
 * userinfo, email and ssh targets, and IPv4. The path classes also run under the
 * spelling fold, which rejoins a path split by a line continuation or spelled with
 * doubled or back slashes. Claim order makes one path one class, and URL userinfo
 * claims before an address, so an ssh URL with a user is one finding.
 */
export function locatorRules(home: string): Rule[] {
  const path = (name: string, pattern: RegExp): Rule => ({ name, pattern, kind: "locator", scope: "identity", folds: ["spelling"] });
  // A home path is not a word a rules file has reason to quote in order to forbid it, so
  // the four account-root classes are checked in every file the gate walks, including the
  // one file exempt from the identity rules. Only the bot's folder stays exemptible,
  // because naming it is how this repository forbids naming it.
  const anywhere = (name: string, pattern: RegExp): Rule => ({ name, pattern, kind: "locator", scope: "everywhere", folds: ["spelling"] });
  const raw = (name: string, pattern: RegExp): Rule => ({ name, pattern, kind: "locator", scope: "everywhere", folds: [] });
  const rules: Rule[] = [path("bot folder path", botFolderPathRe(false))];
  if (home.trim() !== "") rules.push(anywhere("home directory", pathRe(home.trim())));
  rules.push(
    anywhere("windows home path", windowsHomeRe()),
    anywhere("macOS home path", macHomeRe()),
    anywhere("unix home path", unixHomeRe()),
    raw("url userinfo", urlUserinfoRe()),
    raw("email or ssh target", emailOrSshRe()),
    // A four-part number introduced as a version is not an address here. That is a
    // precision choice the gate makes for the repository's own text, where it blocks;
    // the scrubber's possible tier takes no such heuristic (amendment 63).
    raw("ipv4 address", new RegExp(String.raw`(?<!\bversions?\s{1,3})` + ipv4Re().source, "i")),
  );
  return rules;
}

// The bot's name, assembled from code points: see chars().
const BOT_NAME = chars(114, 117, 115, 116, 121);

/** Identity rules: the gate's words and its path classes. */
export function identityRules(facts: HostFacts): Rule[] {
  return [...wordRules(facts), ...locatorRules(facts.home).filter((rule) => rule.scope === "identity")];
}

/**
 * The gate's identity words, which the scrubber does not run in this form: words that
 * identify this machine and its owner.
 */
export function wordRules(facts: HostFacts): Rule[] {
  const rules: Rule[] = [wordRule("bot name", BOT_NAME)];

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
 * Every rule the gate runs over a committed file: its identity words, the shared
 * credential formats, then its own locators. Credentials claim before locators, so a
 * path or an address can never absorb a credential's span.
 */
export function gateRules(facts: HostFacts): Rule[] {
  return [...wordRules(facts), ...credentialRules(), ...locatorRules(facts.home)];
}

/**
 * Two folds, because the tricks that hide a name differ from the tricks that hide a
 * path, and one fold that does both invents matches it should not.
 *
 * `spelling` folds backslash runs to a single slash, collapses doubled slashes, removes
 * a backslash line continuation, and joins adjacent quoted string literals (`"a" + "b"`
 * across optional whitespace or newlines). It keeps bare line breaks unjoined, so a
 * route ending at `/` cannot merge with the next line's word.
 *
 * `seams` additionally removes all quotes, `+` signs, whitespace and bare line breaks,
 * which is how a word gets split across lines. Only word-shaped rules run on this fold:
 * joining bare lines can put a `/` in front of an ordinary word, so path rules run on
 * `spelling` alone.
 */
export type Fold = "spelling" | "seams";

/** Normalised text with, for each character, the source line it came from. */
export type Normalised = { text: string; lineAt: number[] };

const QUOTED_SEAM = /["'`]\s*\+\s*["'`]/y;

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

    if (fold === "spelling" && (char === '"' || char === "'" || char === "`")) {
      QUOTED_SEAM.lastIndex = index;
      const seam = QUOTED_SEAM.exec(text);
      if (seam !== null) {
        for (const part of seam[0]) {
          if (part === "\n") line += 1;
        }
        index += seam[0].length;
        continue;
      }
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

/** The 1-based line each character offset of `text` sits on. */
function lineOf(text: string): (offset: number) => number {
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

/** Map gate rules to `MatchableRule` overlap metadata so definite path locators and credentials both report on `line`. */
function matchableGateRules(rules: Rule[]): MatchableRule[] {
  return rules.map((rule) => ({
    name: rule.name,
    pattern: rule.pattern,
    ...(rule.confirm !== undefined ? { confirm: rule.confirm } : {}),
    ...(rule.kind === "credential"
      ? { tier: "definite" as const, group: "credential" as const }
      : rule.folds.includes("spelling") && (rule.name === "bot folder path" || rule.name === "home directory")
        ? { tier: "definite" as const, group: "locator" as const, isPath: true }
        : { tier: "possible" as const, group: "locator" as const, isPath: rule.folds.includes("spelling") }),
  }));
}

/**
 * Every finding in one file's text. The credential and locator rules run together over
 * the whole raw text through `matchRules`, the scan the scrubber runs on a field, so
 * the two consumers agree on credential text that spans lines, credentials and host
 * facts both report when they overlap (amendment 78), and credentials claim before
 * generic locators. The gate's words run on each raw line. Then every rule that allows
 * a fold runs again on the folded text, so a name or a path that is split rather than
 * written is still found. Binary content is skipped on a NUL byte, not an extension.
 */
export function scanText(file: string, text: string, rules: Rule[]): Finding[] {
  if (text.includes("\0")) return []; // Binary content carries no name to find.
  const findings: Finding[] = [];
  const shared = rules.filter((rule) => rule.kind !== "word");
  const words = rules.filter((rule) => rule.kind === "word");

  const rawLine = lineOf(text);
  for (const match of matchRules(text, matchableGateRules(shared))) {
    findings.push({ file, line: rawLine(match.start), rule: match.rule, via: "line" });
  }

  const lines = text.split(/\r?\n/);
  for (const [offset, line] of lines.entries()) {
    for (const rule of words) {
      if (rule.pattern.test(line)) findings.push({ file, line: offset + 1, rule: rule.name, via: "line" });
    }
  }

  for (const fold of ["spelling", "seams"] as const) {
    const folded = normalise(text, fold);
    const allowed = rules.filter((each) => each.folds.includes(fold));
    // The path locators run together, so the folded text keeps one class per span as
    // the raw text does; each word rule runs on its own, since a name is never a span
    // another word could claim.
    const passes = [allowed.filter((rule) => rule.kind !== "word"), ...allowed.filter((rule) => rule.kind === "word").map((rule) => [rule])];
    for (const pass of passes) {
      for (const match of matchRules(folded.text, matchableGateRules(pass))) {
        findings.push({ file, line: folded.lineAt[match.start] ?? 1, rule: match.rule, via: "text" });
      }
    }
  }

  return findings;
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
  const rules = gateRules(facts);
  const findings: Finding[] = [];
  for (const file of files) {
    if (IDENTITY_EXEMPT.includes(file)) {
      findings.push(...scanReadFile(options.repoRoot, file, rules.filter((rule) => rule.scope === "everywhere")));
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
