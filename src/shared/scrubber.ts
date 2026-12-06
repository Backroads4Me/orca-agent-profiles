// The export scrubber (brief 140-146, S5).
//
// A team file is shared through git and read on other machines, so the bytes an
// export writes must carry no credential and nothing that names the owner or their
// machine. Before any write, the scrubber scans every string that travels - the
// team's description, the lead's and every member's text, names and ids, and every
// fallback's `when` - and reports each match by class, tier and count. The export
// refuses until every finding is removed or accepted by the owner.
//
// Findings come in two tiers (amendments 62-64, D50):
//
//   - `definite`: something ordinary prose cannot produce. The shared credential
//     formats in `secret-rules.ts`, and the exact host facts: the owner's home
//     directory, a bot's folder, the host name and the user name. Each is accepted
//     one at a time, per field and class.
//   - `possible`: a shape ordinary text can also have - a generic home path, an
//     email or ssh target, URL userinfo, an IPv4-shaped number, an issuer prefix
//     before a word or a mask, a credential key followed by a colon and a token, and
//     a placeholder where a credential would go. Listed with its count, and accepted together
//     by one owner action (`acceptPossible`). A false positive here is expected and
//     is not a defect; these rules are kept simple on purpose.
//
// Rules the scrubber holds itself:
//
//   - Definite rules claim before possible rules, so a possible rule never absorbs or
//     hides one. The three rule kinds are credential, locator (including the definite
//     bot-folder and home-directory paths) and host fact (host name and user name);
//     distinct definite kinds and host facts against any other kind both report when
//     they overlap (amendment 78a), with path containment against non-path rules
//     decided by anchored root rather than path tail.
//   - A report carries class, tier, field path, count and a digest of the field
//     text, never the matched value: it is shown to a human and may be logged.
//   - An acceptance names the field, the class and the field text's digest, so
//     editing the field, adding a second match, or moving another member's text into
//     the slot leaves it stale. An acceptance is plain data, re-derivable from those
//     three values, so it still resolves after crossing from the panel to the worker
//     (amendment 74); it lives in the export session's memory and is never written
//     (amendment 70).
//
// The scrubber shares exactly the credential formats with the privacy gate; its
// locator rules differ from the gate's on purpose and are not folded, because the
// owner is not hiding text from themselves (amendment 64).
//
// Browser-safe: this module imports only the rule modules, and the host facts it
// scrubs against are supplied by the caller.

import { botFolderPathRe, emailOrSshRe, ipv4Re, macHomeRe, pathRe, unixHomeRe, urlUserinfoRe, windowsHomeRe, wordRe } from "./locators.ts";
import {
  CREDENTIAL_KEY_SOURCE,
  isPlaceholder,
  issuerPrefixRe,
  matchRules,
  SECRET_RULES,
  valueBody,
  type RuleTier,
  type SecretRule,
} from "./secret-rules.ts";

/** One string the export carries, named by where it sits in the team file. */
export type ScrubField = { path: string; text: string };

/** The host facts the definite locator rules need. No reading of the environment here. */
export type ScrubHost = {
  /** The user's home directory, as an absolute path. */
  home: string;
  /** This machine's host name, when the caller knows it. */
  hostName?: string;
  /** The account's user name, when the caller knows it. */
  userName?: string;
};

/** One rule's matches inside one field: class, tier, where, how many, and which text. Never what. */
export type ScrubFinding = {
  path: string;
  rule: string;
  tier: RuleTier;
  count: number;
  /** `fieldDigest` of the whole field text the finding was made in. */
  digest: string;
};

/**
 * A finding the owner has decided is not private: this class, on this field, in this
 * exact field text. `acceptFinding` and `acceptPossible` make one; it is plain data,
 * so it resolves in any JavaScript context that holds the same report (amendment 74),
 * and it is never persisted (amendment 70).
 */
export type ScrubAcceptance = {
  readonly path: string;
  readonly rule: string;
  readonly digest: string;
};

/** What a scan found, with the report a surface shows before anything is removed. */
export type ScrubReport = {
  findings: ScrubFinding[];
  /** Matches per class across all fields, for the "what was found" summary. */
  counts: Record<string, number>;
  /** Whether the scan found nothing, which is the state a save may skip. */
  clean: boolean;
  /** Human-readable lines of `path: N [possible ]class`; never carries a matched value. */
  summary(): string[];
};

/** A host name or user name too short or too generic to identify anyone. */
function identifyingWord(word: string | undefined): string | undefined {
  const trimmed = word?.trim() ?? "";
  return trimmed.length >= 3 && trimmed.toLowerCase() !== "localhost" ? trimmed : undefined;
}

/**
 * The exact host facts (amendment 62d): definite, because text matching them is this
 * owner's machine whatever sentence it sits in. The path facts (`bot folder path` and
 * `home directory`) belong to the `locator` kind so `one path is one class` holds
 * inside `locator` while `host name` and `user name` stay `host-fact` words and still
 * report inside an overlapping home or bot-folder root (amendment 78a). A bot folder
 * claims before the home directory, so a bot folder under the home reads as one
 * finding of the bot folder.
 */
export function hostFactRules(host: ScrubHost): SecretRule[] {
  const rules: SecretRule[] = [
    { name: "bot folder path", plural: "bot folder paths", tier: "definite", group: "locator", isPath: true, pattern: botFolderPathRe(true) },
  ];
  const home = host.home.trim();
  if (home !== "") rules.push({ name: "home directory", plural: "home directories", tier: "definite", group: "locator", isPath: true, pattern: pathRe(home) });
  const hostName = identifyingWord(host.hostName);
  if (hostName !== undefined) rules.push({ name: "host name", plural: "host names", tier: "definite", group: "host-fact", pattern: wordRe(hostName) });
  const userName = identifyingWord(host.userName);
  if (userName !== undefined) rules.push({ name: "user name", plural: "user names", tier: "definite", group: "host-fact", pattern: wordRe(userName) });
  return rules;
}

/**
 * The possible tier (amendment 63): shapes ordinary text can also have. No precision
 * heuristic is added to these; their false positives cost the owner one keypress.
 *
 *   - `issuer prefix`: an issuer prefix glued to 20 or more characters that carry no
 *     evidence - a letters-only body, which is a word or a real key that drew no
 *     digit, or a mask (amendment 73).
 *   - `credential value`: a credential key with a value the definite rule refused,
 *     which is a placeholder (a quoted `changeme`, a glued `env`; amendment 72),
 *     or a key met by a colon or a spaced `=` and a single unquoted token holding a
 *     digit or a symbol, which a password can be and so can a version or a
 *     kebab-case name.
 */
export function possibleRules(): SecretRule[] {
  return [
    { name: "issuer prefix", plural: "issuer prefixes", tier: "possible", group: "credential", pattern: issuerPrefixRe() },
    {
      name: "credential value",
      plural: "credential values",
      tier: "possible",
      group: "credential",
      pattern: new RegExp(
        `${CREDENTIAL_KEY_SOURCE}(?<close>["']?)(?<separator>\\s*[:=]\\s*)` +
          `(?:(?<quote>["'])(?<quoted>(?:(?!\\k<quote>)[^\\n])+)\\k<quote>|(?<value><[^<>\\n]*>|[^\\s"'<>]+))`,
        "i",
      ),
      confirm: (match) => {
        const groups = match.groups ?? {};
        // The definite rule claims every quoted or glued value that is not a
        // placeholder first, so what reaches here in those frames is a placeholder.
        if (groups["quoted"] !== undefined) return true;
        const value = valueBody(groups["value"] ?? "");
        if (value === "") return false;
        if (groups["close"] === "" && groups["separator"] === "=") return true;
        return /[^A-Za-z]/.test(value) || isPlaceholder(value);
      },
    },
    { name: "url userinfo", plural: "url userinfo", tier: "possible", group: "locator", pattern: urlUserinfoRe() },
    { name: "email or ssh target", plural: "email or ssh targets", tier: "possible", group: "locator", pattern: emailOrSshRe() },
    { name: "ipv4 address", plural: "ipv4 addresses", tier: "possible", group: "locator", pattern: ipv4Re() },
    { name: "windows home path", plural: "windows home paths", tier: "possible", group: "locator", isPath: true, pattern: windowsHomeRe() },
    { name: "macOS home path", plural: "macOS home paths", tier: "possible", group: "locator", isPath: true, pattern: macHomeRe() },
    { name: "unix home path", plural: "unix home paths", tier: "possible", group: "locator", isPath: true, pattern: unixHomeRe() },
  ];
}

/**
 * Every rule the scrubber runs, in claim order: the shared credential formats, then
 * the host facts, then the possible tier. Definite before possible is what keeps a
 * possible span from absorbing a definite one.
 */
export function scrubRules(host: ScrubHost): SecretRule[] {
  return [...SECRET_RULES, ...hostFactRules(host), ...possibleRules()];
}

// SHA-256 (FIPS 180-4), written out because this module must run in the panel's
// browser bundle with no dependency and no async crypto.subtle round trip.
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function sha256Hex(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded.length - 4, bitLength >>> 0);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Array<number>(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] = (h[0]! + a) | 0;
    h[1] = (h[1]! + b) | 0;
    h[2] = (h[2]! + c) | 0;
    h[3] = (h[3]! + d) | 0;
    h[4] = (h[4]! + e) | 0;
    h[5] = (h[5]! + f) | 0;
    h[6] = (h[6]! + g) | 0;
    h[7] = (h[7]! + hh) | 0;
  }
  // >>> 0 because JavaScript bitwise operations produce signed int32 values.
  return h.map((word) => (word >>> 0).toString(16).padStart(8, "0")).join("");
}

/**
 * The digest an acceptance is bound to: SHA-256 of the whole field text, domain-
 * separated. It identifies the text without carrying it: a report or a log that holds
 * it holds no matched value, and the text cannot be read back from it.
 */
export function fieldDigest(text: string): string {
  return sha256Hex(new TextEncoder().encode(`agent-profiles scrub field v1\0${text}`));
}

/**
 * Scan the strings an export carries. Each finding says the class, its tier, the
 * field, the count and the field text's digest; the matched text appears nowhere in
 * the result.
 */
export function scrubFields(fields: readonly ScrubField[], host: ScrubHost): ScrubReport {
  const rules = scrubRules(host);
  const pluralByRule = new Map(rules.map((rule) => [rule.name, rule.plural]));
  const findings: ScrubFinding[] = [];
  const counts: Record<string, number> = {};

  for (const field of fields) {
    if (field.text === "") continue;
    const perRule = new Map<string, number>();
    for (const match of matchRules(field.text, rules)) perRule.set(match.rule, (perRule.get(match.rule) ?? 0) + 1);
    if (perRule.size === 0) continue;
    const digest = fieldDigest(field.text);
    // Findings keep the rule order, so a report reads the same way for the same text.
    for (const rule of rules) {
      const count = perRule.get(rule.name);
      if (count === undefined) continue;
      findings.push({ path: field.path, rule: rule.name, tier: rule.tier, count, digest });
      counts[rule.name] = (counts[rule.name] ?? 0) + count;
    }
  }

  return {
    findings,
    counts,
    clean: findings.length === 0,
    summary() {
      // The class word comes from the rule's own plural, so two matches of
      // `ipv4 address` read as `2 possible ipv4 addresses`. This is the line a person
      // decides on before accepting an export, and it says which tier it is.
      return findings.map((finding) => {
        const word = finding.count === 1 ? finding.rule : pluralByRule.get(finding.rule) ?? `${finding.rule}s`;
        const tier = finding.tier === "possible" ? "possible " : "";
        return `${finding.path}: ${finding.count} ${tier}${word}`;
      });
    },
  };
}

/**
 * Scan one value the export carries, under the same report contract as
 * `scrubFields`: class, tier and count, never the match.
 */
export function scrubValue(path: string, text: string, host: ScrubHost): ScrubReport {
  return scrubFields([{ path, text }], host);
}

/**
 * An acceptance: frozen, so one cannot be edited onto another field after it is made.
 * Nothing here writes it anywhere; amendment 70 keeps acceptances in the export
 * session's memory, and the digest makes one stale the moment its field changes.
 */
function grant(path: string, rule: string, digest: string): ScrubAcceptance {
  return Object.freeze({ path, rule, digest });
}

/**
 * The acceptance an owner gives for one finding: its field, its class, its exact text.
 * It is plain data, re-derivable from those three values alone, so a panel can make
 * it and a worker can honour it after it crossed a structured clone (amendment 74).
 */
export function acceptFinding(finding: Pick<ScrubFinding, "path" | "rule" | "digest">): ScrubAcceptance {
  return grant(finding.path, finding.rule, finding.digest);
}

/**
 * The acceptances for every possible finding of a report, the one owner action that
 * clears the possible tier (amendment 63), or for one possible class when `rule` is
 * given (amendment 68's per-class reading). Definite findings are never included.
 * Each acceptance is bound to its own field's text, like any other.
 */
export function acceptPossible(report: ScrubReport, rule?: string): ScrubAcceptance[] {
  return report.findings
    .filter((finding) => finding.tier === "possible" && (rule === undefined || finding.rule === rule))
    .map(acceptFinding);
}

/** Whether a value has an acceptance's shape: three strings, the digest a SHA-256 hex digest. */
function isAcceptance(value: unknown): value is ScrubAcceptance {
  if (value === null || typeof value !== "object") return false;
  const { path, rule, digest } = value as Record<string, unknown>;
  return typeof path === "string" && typeof rule === "string" && typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest);
}

/**
 * What still blocks the export once the owner's acceptances are taken into
 * account. The export runs only when this is empty: every match removed, or
 * explicitly accepted as "this class on this field, in this text, is not private"
 * (D17: the save opens with zero unresolved matches). An acceptance resolves the
 * finding whose path, class and digest it names exactly, in whichever JavaScript
 * context it was made (amendment 74); one whose digest no longer matches the field is
 * stale and resolves nothing.
 */
export function unresolved(report: ScrubReport, accepted: readonly ScrubAcceptance[] = []): ScrubFinding[] {
  const live = accepted.filter(isAcceptance);
  return report.findings.filter(
    (finding) => !live.some((each) => each.path === finding.path && each.rule === finding.rule && each.digest === finding.digest),
  );
}

/** Whether the export may write, given the owner's acceptances. */
export function exportAllowed(report: ScrubReport, accepted: readonly ScrubAcceptance[] = []): boolean {
  return unresolved(report, accepted).length === 0;
}

/**
 * Every string an export carries, named by its dotted position the way the
 * validator names paths (`team.description`, `members.0.whenToUse`,
 * `fallbacks.0.for.1`). The walk is over the value, not over a list of known keys:
 * a team file that leaves the machine carries every string in it, so every string
 * is scanned, and a field added to the schema later is scanned without anyone
 * remembering to list it (amendment 59). Values are scanned as the author wrote them;
 * nothing here trims (amendment 58). An object that contains itself is walked once
 * along each path: a cycle holds no string the first visit did not already reach.
 */
export function scrubFieldsOf(team: unknown): ScrubField[] {
  const fields: ScrubField[] = [];
  const onPath = new Set<object>();
  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      if (path !== "") fields.push({ path, text: node });
      return;
    }
    if (node === null || typeof node !== "object" || onPath.has(node)) return;
    onPath.add(node);
    if (Array.isArray(node)) {
      node.forEach((each, index) => walk(each, path === "" ? String(index) : `${path}.${index}`));
    } else {
      for (const [key, value] of Object.entries(node)) walk(value, path === "" ? key : `${path}.${key}`);
    }
    onPath.delete(node);
  };
  walk(team, "");
  return fields;
}
