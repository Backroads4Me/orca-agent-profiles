// The definite credential formats, and the one way of running a rule set, shared by
// the export scrubber (`scrubber.ts`) and the privacy gate (`dev/privacy-gate.ts`).
//
// A rule here may block on its own, so its match must be something ordinary prose
// cannot produce (amendment 62). Every rule needs at least one of:
//
//   - an issuer prefix no English word spells, glued to at least 20 characters of the
//     issuer's alphabet holding a digit or a symbol (`ghp_`, `glpat-`, `xoxb-`, `AKIA`,
//     `AIza`, `ya29.`, `rk_live_`): a body of letters alone is a word, and a word
//     after a prefix is a sentence about the prefix (amendment 73);
//   - for a prefix English words can spell (`sk-`, `sk_live_`, `github_pat_`), a run
//     of 20 letters and digits holding a digit, which prose never writes;
//   - a whole format: a private-key fence, or a three-segment JWT whose first two
//     segments decode to JSON objects;
//   - machine syntax: a quote, an `=` with no space on either side, a `://user:pass@`
//     authority, `+` or `=` inside a Base64 value, or the decode of HTTP Basic.
//
// A value that is a placeholder (`changeme`, `$VAR`, `<key>`, a mask) is never the
// evidence either (amendment 72): the definite rule refuses it, and the scrubber's
// possible tier still shows it, so a placeholder is visible and never blocks.
//
// Capitalisation, a digit on its own, a colon followed by a word and any entropy
// score are never the evidence. `tests/scrubber-properties.test.ts` holds this as a
// property (P1): a generator over ordinary English, the rules' own words included,
// never produces a match.
//
// Only these formats are shared. Locator and identity rules (paths, email, IPv4, a
// host's names) are each consumer's own and differ on purpose (amendment 64, D45);
// their shape builders live in `locators.ts`.
//
// The three rule kinds are credential, host fact and locator (amendment 78a). Distinct
// definite kinds, and host-fact rules against any other kind, both report when they
// overlap; within the same kind, and between credential and locator when a possible rule
// is involved, earlier matches claim first (with path containment against non-path rules
// bounded by anchored root) so one path stays one class and credentials stay definite.
//
// Browser-safe: this module imports nothing. Every forbidden marker it carries is
// assembled from code points, so the gate's scan of this file does not rebuild a
// secret shape from the rule definition itself.

/** Assemble a forbidden literal from code points. */
export function chars(...codePoints: number[]): string {
  return String.fromCodePoint(...codePoints);
}

/** Escape a literal for embedding in a RegExp source. */
export function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * Whether a finding blocks an export on its own (`definite`), or is listed with its
 * count and cleared together with the rest of its tier by one owner action
 * (`possible`, amendments 63 and 68).
 */
export type RuleTier = "definite" | "possible";

/** Which rule kind a rule belongs to (amendment 78a): definite kinds never suppress each other. */
export type RuleGroup = "credential" | "host-fact" | "locator";

/** One rule: a stable class name, its tier, the candidate pattern, and its evidence. */
export type SecretRule = {
  /** The class a report shows. Stable: accepted findings are named by it. */
  name: string;
  /** How the report words the class when more than one matched. */
  plural: string;
  tier: RuleTier;
  /** Which rule family owns this rule when resolving overlaps (defaults to `"credential"`). */
  group?: RuleGroup;
  /** Whether this rule matches a filesystem path whose `(?<root>...)` group bounds containment. */
  isPath?: boolean;
  /** The candidate shape. Named groups, when present, are what `confirm` reads. */
  pattern: RegExp;
  /** The machine-syntax evidence a candidate must carry; absent, the shape is the evidence. */
  confirm?: (match: RegExpExecArray) => boolean;
};

/** Sentence punctuation that can close a value in prose and is not part of it. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;

/** A value with the sentence punctuation that may follow it taken off. */
export function valueBody(value: string): string {
  return value.replace(TRAILING_PUNCTUATION, "");
}

/**
 * Whether text holds a run of at least 20 letters and digits, uninterrupted, with a
 * digit inside it. Prose never writes one: its words hold no digit, and its numbers
 * are short or broken by dots. Random issuer bodies of the claimed lengths almost
 * always do.
 */
export function hasStrongRun(text: string): boolean {
  return /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{20,}/.test(text);
}

/**
 * The words documentation writes where a credential goes. A short list on purpose: a
 * value it names is demoted to the possible tier, never dropped, so a real secret that
 * happens to be spelled `changeme` is still shown to the owner (amendment 72).
 */
export const PLACEHOLDER_WORDS: ReadonlySet<string> = new Set([
  "changeme",
  "default",
  "none",
  "null",
  "env",
  "optional",
  "example",
  "placeholder",
  "redacted",
]);

/**
 * A value that names where a secret lives, or stands in for one, rather than being
 * one (amendment 72): a `$X`, `${X}`, `%X%` or `{{ x }}` reference, a `<x>` slot, a
 * mask with no letter or digit (`***`) or of one repeated character (`xxxxxxxx`), a
 * `your...` placeholder without digits, a short uppercase name (`TOKEN`) or underscore
 * variable name (`YOUR_API_KEY`, `API_KEY_2`), a short integer or dotted version, a
 * boolean, or one of `PLACEHOLDER_WORDS`. A definite rule refuses such a value; the
 * scrubber's possible tier reports it.
 */
export function isPlaceholder(value: string): boolean {
  const text = value.trim();
  return (
    text === "" ||
    text.startsWith("$") ||
    /^%[A-Za-z_][A-Za-z0-9_]*%$/.test(text) ||
    /^\{\{[^{}]*\}\}$/.test(text) ||
    /^<[^<>]*>$/.test(text) ||
    !/[A-Za-z0-9]/.test(text) ||
    /^([A-Za-z0-9])\1*$/.test(text) ||
    /^(?:your|Your|YOUR)(?:$|[\s._-][A-Za-z\s._-]*|[A-Z][A-Za-z]*)$/.test(text) ||
    /^(?:[A-Z]{2,8}|[A-Z]+(?:_[A-Z]+)+(?:_\d)?)$/.test(text) ||
    /^(?:\d{1,8}|\d+(?:\.\d+)+)$/.test(text) ||
    /^(?:true|false)$/i.test(text) ||
    PLACEHOLDER_WORDS.has(text.toLowerCase())
  );
}

/**
 * Whether an issuer token's body is a mask rather than a draw from the issuer's
 * alphabet: a run of eight or more of one character (`xxxxxxxx`, `00000000`), or a
 * `your` segment (`xoxe-1-Your-Refresh-Token`, the shape issuer documentation shows).
 * A random body holds neither except with negligible probability.
 */
function isMaskedBody(body: string): boolean {
  return /([A-Za-z0-9])\1{7}/.test(body) || /(?:^|[-_.])your(?:[-_.]|$)/i.test(body);
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Decode canonical Base64 (length a multiple of four) to bytes, or null when it is not that. */
function decodeBase64(text: string): number[] | null {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of text.replace(/=+$/, "")) {
    buffer = (buffer << 6) | BASE64_ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return bytes;
}

/**
 * Whether a value is an HTTP Basic credential (RFC 7617): canonical Base64 of at least
 * eight characters decoding to printable ASCII with a colon that has text on both
 * sides, which is `user:pass`. The eight-character floor and the two-sided colon are
 * what keep a dictionary word out: the one English word whose decode is printable
 * with a colon inside it is four letters long.
 */
export function basicCredential(value: string): boolean {
  if (value.length < 8) return false;
  const bytes = decodeBase64(value);
  if (bytes === null) return false;
  if (!bytes.every((byte) => byte >= 0x20 && byte < 0x7f)) return false;
  const colon = bytes.indexOf(0x3a);
  return colon > 0 && colon < bytes.length - 1;
}

/**
 * Whether a value is canonical Base64 of at least 20 characters carrying `+` or `=`,
 * the two Base64 characters prose never writes. Unpadded Base64 of letters alone is
 * indistinguishable from a long word, so it is not claimed here.
 */
export function framedBase64(value: string): boolean {
  return value.length >= 20 && /[+=]/.test(value) && decodeBase64(value) !== null;
}

/** A JSON Web Token by shape (RFC 7519): three Base64url segments, the first two opening a JSON object. */
const JWT_SOURCE = String.raw`eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*`;
const JWT_WHOLE = new RegExp(`^${JWT_SOURCE}$`);

/** One Base64url segment (RFC 7515 section 2) decoded and parsed as a JSON object, or undefined. */
function base64urlObject(segment: string): Record<string, unknown> | undefined {
  const standard = segment.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = decodeBase64(standard + "=".repeat((4 - (standard.length % 4)) % 4));
  if (bytes === null) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes)));
  } catch {
    return undefined;
  }
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
}

/**
 * Whether a JWT-shaped string is a whole token: its header decodes to a JSON object
 * naming an `alg` (RFC 7515 section 4.1.1 makes it required) and its claims to a JSON
 * object (RFC 7519 section 7.2). `eyJa.eyJb.sig` has the shape and is a fragment.
 */
export function isJwt(text: string): boolean {
  const [header = "", claims = ""] = text.split(".");
  return typeof base64urlObject(header)?.["alg"] === "string" && base64urlObject(claims) !== undefined;
}

/** The `-----` that fences a PEM block, and the word PRIVATE, assembled: see chars(). */
const PEM_DASHES = chars(45, 45, 45, 45, 45);
const PRIVATE = chars(80, 82, 73, 86, 65, 84, 69);

/** No letter, digit or underscore before a token: the prefix starts the token. */
const TOKEN_START = String.raw`(?<![A-Za-z0-9_])`;

/**
 * One issuer's token: the prefix, the body in the issuer's alphabet, and what the body
 * must show to be definite.
 *
 *   - `body`: a digit or a symbol somewhere in the body (amendment 73). The prefix is
 *     spelled by no English word, so only a sentence about the prefix puts a word
 *     after it, and a word is letters alone.
 *   - `strong run`: the prefix can be spelled from English words under compounding
 *     (`sk`, `org`, `live`, `test`, `github`, `pat`, `ant`), so the body must hold a
 *     run of 20 letters and digits with a digit inside it.
 *   - `jwt`: the body is a whole JWT.
 *
 * A masked body (`isMaskedBody`) is never definite. `wordBody` is the shape the
 * scrubber's possible tier reads after a spelled prefix, where the definite body is
 * open-ended.
 */
type Issuer = { prefix: string; body: string; evidence: "body" | "strong run" | "jwt"; wordBody?: string };

/**
 * The claimed issuers, in alternation order. Each prefix also takes the wrong one of
 * `-` and `_` as its separator, the way a hand-copied token gets mistyped. D50's
 * coverage table gives each its source.
 */
const ISSUERS: readonly Issuer[] = [
  // GitHub's stateless installation token, `ghs_`, the app id, `_`, then a JWT. First,
  // so a long app id is not read as an opaque `ghs_` body.
  { prefix: String.raw`ghs_[A-Za-z0-9]+_`, body: JWT_SOURCE, evidence: "jwt" },
  { prefix: String.raw`gh[pousr][_-]`, body: String.raw`[A-Za-z0-9]{20,}`, evidence: "body" },
  { prefix: String.raw`gl(?:pat|oas|dt|rtr?|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct)[-_]`, body: String.raw`[A-Za-z0-9_-]{20,}`, evidence: "body" },
  { prefix: String.raw`(?:xoxe\.)?(?:xox[abeprs]|xapp|xwfp)[-_]`, body: String.raw`[A-Za-z0-9-]{20,}`, evidence: "body" },
  // An access key id is 16 to 128 characters with its prefix (IAM API, AccessKey).
  { prefix: "(?:AKIA|ASIA|ABIA|ACCA)", body: String.raw`[A-Z0-9]{12,124}(?![A-Za-z0-9])`, evidence: "body" },
  { prefix: "AIza", body: String.raw`[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])`, evidence: "body" },
  // Service-account tokens carry dot segments after the prefix (`ya29.c.`).
  { prefix: String.raw`ya29\.`, body: String.raw`(?:[A-Za-z0-9_-]+\.)*[A-Za-z0-9_-]{20,}`, evidence: "body" },
  { prefix: String.raw`rk[-_](?:live|test)[-_]`, body: String.raw`[A-Za-z0-9]{20,}`, evidence: "body" },
  // `sk_org_` / `sk_live_` / `sk_test_` sit before generic `sk-` so Stripe keys keep
  // their stricter `[A-Za-z0-9]+` body; every prefix accepts swapped `-` and `_`.
  { prefix: String.raw`sk[-_](?:org[-_](?:(?:live|test)[-_])?|(?:live|test)[-_])`, body: String.raw`[A-Za-z0-9]+`, evidence: "strong run", wordBody: String.raw`[A-Za-z0-9]{20,}` },
  // `sk-` takes any `<word>-` segments before the body, which covers `sk-proj-`,
  // `sk-ant-api03-`, `sk-svcacct-` and `sk-admin-` alike.
  { prefix: String.raw`sk[-_]`, body: String.raw`[A-Za-z0-9_-]+`, evidence: "strong run", wordBody: String.raw`(?:[A-Za-z0-9]+[-_])*[A-Za-z0-9]{20,}` },
  { prefix: String.raw`github[-_]pat[-_]`, body: String.raw`[A-Za-z0-9_-]+`, evidence: "strong run", wordBody: String.raw`(?:[A-Za-z0-9]+[-_])*[A-Za-z0-9]{20,}` },
];

/** Every issuer as one alternation, each body captured as `b<index>` so a confirm knows whose it is. */
const ISSUER_SOURCE = ISSUERS.map((issuer, index) => `${issuer.prefix}(?<b${index}>${issuer.body})`).join("|");
const ISSUER_TOKEN = new RegExp(`${TOKEN_START}(?:${ISSUER_SOURCE})`);
const ISSUER_WHOLE = new RegExp(`^(?:${ISSUER_SOURCE})$`);

/** Whether an issuer candidate carries its issuer's evidence. */
function issuerEvidence(match: RegExpExecArray): boolean {
  const groups = match.groups ?? {};
  const index = ISSUERS.findIndex((_, at) => groups[`b${at}`] !== undefined);
  const issuer = ISSUERS[index];
  const body = groups[`b${index}`];
  if (issuer === undefined || body === undefined) return false;
  if (issuer.evidence === "jwt") return isJwt(body);
  if (isMaskedBody(body)) return false;
  return issuer.evidence === "strong run" ? hasStrongRun(body) : /[^A-Za-z]/.test(body);
}

/** Whether a value is, as a whole, an issuer token this module claims. */
function isIssuerToken(value: string): boolean {
  const match = ISSUER_WHOLE.exec(value);
  return match !== null && issuerEvidence(match);
}

/**
 * An issuer prefix glued to 20 or more characters of its alphabet, with no evidence
 * required: the shape the scrubber's possible tier reports when the definite rule
 * refused it, so a letters-only body (`rk_live_internationalization`, or a real key
 * that drew no digit) or a masked one is shown and never blocks (amendments 72, 73).
 */
export function issuerPrefixRe(): RegExp {
  const loose = ISSUERS.filter((issuer) => issuer.evidence !== "jwt").map((issuer) => `${issuer.prefix}${issuer.wordBody ?? issuer.body}`);
  return new RegExp(`${TOKEN_START}(?:${loose.join("|")})`);
}

/** What a Bearer value has to be: a JWT, an issuer token, a strong run, or framed Base64. */
function bearerCredential(value: string): boolean {
  return (JWT_WHOLE.test(value) && isJwt(value)) || isIssuerToken(value) || hasStrongRun(value) || framedBase64(value);
}

/**
 * The credential key names (amendment 62c): any identifier ending in one of these, in
 * any case and with `_` or `-` between words, as in `db_password`, `GITHUB_TOKEN`,
 * `clientSecret` or `--api-key`.
 */
export const CREDENTIAL_KEY_SOURCE = String.raw`(?<![A-Za-z0-9])[A-Za-z0-9_.-]*?(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|secret[_-]?key)`;

/**
 * The definite credential formats, in claim order. The names are the vocabulary a
 * scrub report shows and an acceptance is named by. `dev-docs/decisions.md` (D50) lists
 * each format with its issuer, shape and published source, and
 * `tests/scrubber-properties.test.ts` generates every row (P2).
 */
export const SECRET_RULES: readonly SecretRule[] = [
  {
    name: "private key",
    plural: "private keys",
    tier: "definite",
    // A fence whose label ends in PRIVATE KEY or PRIVATE KEY BLOCK, with any label of
    // letters, digits and spaces before it (RFC 7468, RFC 4880, OpenSSH), or GnuPG's
    // PGP SECRET KEY BLOCK. In any case: RFC 7468 labels are formally uppercase, and a
    // lowercased key is still a key. With its matching END fence the whole block is one
    // span; a lone END fence is a finding of its own.
    pattern: new RegExp(
      `${PEM_DASHES}BEGIN ([A-Z0-9 ]*${PRIVATE} KEY(?: BLOCK)?|PGP SECRET KEY BLOCK)${PEM_DASHES}` +
        `(?:(?:(?!${PEM_DASHES})[\\s\\S])*${PEM_DASHES}END \\1${PEM_DASHES})?` +
        `|${PEM_DASHES}END (?:[A-Z0-9 ]*${PRIVATE} KEY(?: BLOCK)?|PGP SECRET KEY BLOCK)${PEM_DASHES}`,
      "i",
    ),
  },
  {
    name: "api token",
    plural: "api tokens",
    tier: "definite",
    pattern: ISSUER_TOKEN,
    confirm: issuerEvidence,
  },
  {
    name: "json web token",
    plural: "json web tokens",
    tier: "definite",
    pattern: new RegExp(String.raw`(?<![A-Za-z0-9_-])${JWT_SOURCE}`),
    confirm: (match) => isJwt(match[0]),
  },
  {
    name: "authorization header",
    plural: "authorization headers",
    tier: "definite",
    // With the header name written out, the value after an optional scheme word must
    // be a credential by shape: a JWT, an issuer token, a strong run, framed Base64,
    // or a Basic pair. With only the scheme word, Bearer needs the first four and
    // Basic needs the pair. A word after the name or the scheme is never enough, and
    // neither is a placeholder.
    pattern: new RegExp(
      String.raw`(?<![A-Za-z0-9_-])(?:(?<header>authorization)["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token|digest)\s+)?|(?<scheme>bearer|basic)\s+["']?)(?<value>[A-Za-z0-9._~+/=-]+)`,
      "i",
    ),
    confirm: (match) => {
      const groups = match.groups ?? {};
      const value = valueBody(groups["value"] ?? "");
      if (isPlaceholder(value)) return false;
      if (groups["header"] !== undefined) return bearerCredential(value) || basicCredential(value);
      if ((groups["scheme"] ?? "").toLowerCase() === "basic") return basicCredential(value);
      return bearerCredential(value);
    },
  },
  {
    name: "credential pair",
    plural: "credential pairs",
    tier: "definite",
    // A credential key with a quoted value of any characters after `:` or `=`, or with
    // a value glued to `=` with no space on either side. A placeholder names where the
    // secret lives and is not one; it and a key followed by a colon and a bare word
    // are the scrubber's possible `credential value`, never this rule's.
    pattern: new RegExp(
      `${CREDENTIAL_KEY_SOURCE}` +
        String.raw`(?:["']?\s*[:=]\s*(?<quote>["'])(?<quoted>(?:(?!\k<quote>)[^\n])+)\k<quote>|=(?<glued>[^\s"'<>=][^\s"'<>]*))`,
      "i",
    ),
    confirm: (match) => {
      const groups = match.groups ?? {};
      if (groups["quoted"] !== undefined) return !isPlaceholder(groups["quoted"]);
      return !isPlaceholder(valueBody(groups["glued"] ?? ""));
    },
  },
  {
    name: "url credentials",
    plural: "url credentials",
    tier: "definite",
    // A password in a URL authority: a user, a colon and a password between the
    // scheme's `//` and an at sign (RFC 3986 3.2.1). Only the
    // authority counts: an at sign after the first `/`, `?` or `#` is path or query. A
    // placeholder password is the scrubber's possible `url userinfo`.
    pattern: new RegExp(String.raw`\b[A-Za-z][A-Za-z0-9+.-]*://[^\s/?#@:]*:(?<password>[^\s/?#@]+)@`),
    confirm: (match) => !isPlaceholder(match.groups?.["password"] ?? ""),
  },
] as const;

/** The shared rule by name, so a caller can ask for one rule. Throws on an unknown name. */
export function secretRule(name: string): SecretRule {
  const found = SECRET_RULES.find((rule) => rule.name === name);
  if (found === undefined) throw new Error(`secret-rules: no secret rule named "${name}"`);
  return found;
}

/** What `matchRules` reads from a rule: its name, its pattern, its evidence check, and its overlap metadata. */
export type MatchableRule = Pick<SecretRule, "name" | "pattern" | "confirm" | "group" | "isPath"> & {
  tier?: RuleTier;
};

/** One counted match: which rule, and the span of text it claimed. Never the text. */
export type RuleMatch = { rule: string; start: number; end: number };

type ClaimedSpan = RuleMatch & {
  tier: RuleTier;
  group: RuleGroup;
  isPath: boolean;
  roots: [number, number][];
};

/** Whether two half-open character intervals intersect. */
function spansOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** Whether any anchored root of `a` overlaps any anchored root of `b`. */
function rootsOverlap(a: ClaimedSpan, b: ClaimedSpan): boolean {
  return a.roots.some(([aStart, aEnd]) => b.roots.some(([bStart, bEnd]) => spansOverlap(aStart, aEnd, bStart, bEnd)));
}

/** Whether an earlier match `other` suppresses `current` under rule-kind, tier and anchored-root rules. */
function shouldCollapse(other: ClaimedSpan, current: ClaimedSpan): boolean {
  if (other.group !== current.group) {
    // Amendment 78a: distinct kinds always report when both are definite, or when a
    // host-fact word meets another kind. Cross-kind collapse survives only between
    // `credential` and `locator` when at least one match is `possible` (`definite
    // claims first` in `tests/scrubber.test.ts`).
    if (other.tier === "definite" && current.tier === "definite") return false;
    if (other.group === "host-fact" || current.group === "host-fact") return false;
  } else if (other.tier === "definite" && current.tier === "definite") {
    if (other.isPath && current.isPath) return spansOverlap(current.start, current.end, other.start, other.end);
    if (other.isPath || current.isPath) return other.rule === current.rule && rootsOverlap(other, current);
    return spansOverlap(current.start, current.end, other.start, other.end);
  }
  if (other.tier === "definite" && other.isPath && !current.isPath) {
    return rootsOverlap(other, current);
  }
  return spansOverlap(current.start, current.end, other.start, other.end);
}

/** The same pattern with `g`, so `lastIndex` is this scan's own. */
function globalOf(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
}

/**
 * Every counted match of `rules` in `text`, in text order. The text is scanned whole,
 * so a value on the line after its key is a match. A candidate `confirm` refuses does
 * not count, and the scan resumes one character on, so a refused candidate cannot hide
 * a real one that starts inside it. Definite rules of different kinds and `host-fact`
 * rules against any other kind both report when they overlap (amendment 78a), while
 * matches of the same kind and `credential`/`locator` pairs involving a `possible` rule
 * collapse earlier-first, with a definite path rule's containment against non-path
 * rules bounded by its anchored root.
 */
export function matchRules(text: string, rules: readonly MatchableRule[]): RuleMatch[] {
  const claimed: ClaimedSpan[] = [];
  for (const rule of rules) {
    const pattern = globalOf(rule.pattern);
    const tier: RuleTier = rule.tier ?? "definite";
    const group: RuleGroup = rule.group ?? "credential";
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (end === start || (rule.confirm !== undefined && !rule.confirm(match))) {
        pattern.lastIndex = start + 1;
        continue;
      }
      const rootGroup = match.groups?.["root"];
      const isPath = rule.isPath === true || rootGroup !== undefined;
      const rootEnd = rootGroup !== undefined ? start + rootGroup.length : end;
      const candidate: ClaimedSpan = { rule: rule.name, tier, group, isPath, start, end, roots: [[start, rootEnd]] };
      const blocker = claimed.find((other) => shouldCollapse(other, candidate));
      if (blocker === undefined) {
        claimed.push(candidate);
      } else if (blocker.isPath && candidate.isPath && blocker.group === candidate.group) {
        blocker.roots.push(...candidate.roots);
      }
    }
  }
  return claimed.map(({ rule, start, end }) => ({ rule, start, end })).sort((a, b) => a.start - b.start);
}
