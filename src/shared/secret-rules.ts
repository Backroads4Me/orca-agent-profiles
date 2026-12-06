// The definite credential formats, and the one way of running a rule set, shared by
// the export scrubber (`scrubber.ts`) and the privacy gate (`dev/privacy-gate.ts`).
//
// A rule here may block on its own, so its match must be something ordinary prose
// cannot produce (amendment 62). Every rule needs at least one of:
//
//   - an issuer prefix no English word spells, glued to a run of the issuer's
//     alphabet (`ghp_`, `glpat-`, `xoxb-`, `AKIA`, `AIza`, `ya29.`, `rk_live_`);
//   - for a prefix English words can spell (`sk-`, `sk_live_`, `github_pat_`), a run
//     of 20 letters and digits holding a digit, which prose never writes;
//   - a whole format: a private-key fence, or a three-segment JWT;
//   - machine syntax: a quote, an `=` with no space on either side, a `://user:pass@`
//     authority, `+` or `=` inside a Base64 value, or the decode of HTTP Basic.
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
// One span of text is one finding. Rules claim spans in the order a consumer lists
// them, and a match overlapping a span an earlier rule claimed is dropped. Both
// consumers put these rules first, so no locator rule can absorb a credential.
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

/** One rule: a stable class name, its tier, the candidate pattern, and its evidence. */
export type SecretRule = {
  /** The class a report shows. Stable: accepted findings are named by it. */
  name: string;
  /** How the report words the class when more than one matched. */
  plural: string;
  tier: RuleTier;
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
 * A value that names where a secret lives rather than being one: a `$X` or `${X}`
 * reference, a `<x>` slot, a mask with no letter or digit (`***`, `...`), a capitals
 * snake-case name (`YOUR_API_KEY`), a pure number or a boolean.
 */
export function isPlaceholder(value: string): boolean {
  const text = value.trim();
  return (
    text === "" ||
    text.startsWith("$") ||
    /^<[^<>]*>$/.test(text) ||
    !/[A-Za-z0-9]/.test(text) ||
    /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(text) ||
    /^\d+(?:\.\d+)*$/.test(text) ||
    /^(?:true|false)$/i.test(text)
  );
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

/** A JSON Web Token (RFC 7519): three Base64url segments, the first two opening a JSON object. */
const JWT_SOURCE = String.raw`eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*`;
const JWT_WHOLE = new RegExp(`^${JWT_SOURCE}$`);

/** The `-----` that fences a PEM block, and the word PRIVATE, assembled: see chars(). */
const PEM_DASHES = chars(45, 45, 45, 45, 45);
const PRIVATE = chars(80, 82, 73, 86, 65, 84, 69);

/** No letter, digit or underscore before a token: the prefix starts the token. */
const TOKEN_START = String.raw`(?<![A-Za-z0-9_])`;

/**
 * Issuer prefixes no English word spells, each glued to at least 20 characters of
 * its issuer's alphabet; AWS and Google API keys at their fixed published lengths.
 */
const UNIQUE_ISSUER_SOURCE = [
  String.raw`gh[pousr]_[A-Za-z0-9]{20,}`,
  String.raw`glpat-[A-Za-z0-9_-]{20,}`,
  String.raw`xox[abprs]-[A-Za-z0-9-]{20,}`,
  String.raw`(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])`,
  String.raw`AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])`,
  String.raw`ya29\.[A-Za-z0-9_-]{20,}`,
  String.raw`rk_(?:live|test)_[A-Za-z0-9]{20,}`,
].join("|");

/**
 * Issuer prefixes English words can spell under kebab or snake compounding (`sk`,
 * `live`, `test`, `github`, `pat`, `ant`). The body must hold a strong run, checked
 * by the rule's confirm. `sk-` takes any `<word>-` segments before the body, which
 * covers `sk-proj-`, `sk-ant-api03-`, `sk-svcacct-` and `sk-admin-` alike.
 */
const COMPOSABLE_ISSUER_SOURCE = [
  String.raw`sk-[A-Za-z0-9_-]+`,
  String.raw`sk_(?:live|test)_[A-Za-z0-9]+`,
  String.raw`github_pat_[A-Za-z0-9_]+`,
].join("|");

const ISSUER_TOKEN = new RegExp(`${TOKEN_START}(?:${UNIQUE_ISSUER_SOURCE}|(?<composable>${COMPOSABLE_ISSUER_SOURCE}))`);

/** Whether a value is, as a whole, an issuer token this module claims. */
function isIssuerToken(value: string): boolean {
  const match = new RegExp(`^(?:${UNIQUE_ISSUER_SOURCE}|(?<composable>${COMPOSABLE_ISSUER_SOURCE}))$`).exec(value);
  if (match === null) return false;
  return match.groups?.["composable"] === undefined || hasStrongRun(value);
}

/** What a Bearer value has to be: a JWT, an issuer token, a strong run, or framed Base64. */
function bearerCredential(value: string): boolean {
  return JWT_WHOLE.test(value) || isIssuerToken(value) || hasStrongRun(value) || framedBase64(value);
}

/**
 * The credential key names (amendment 62c): any identifier ending in one of these, in
 * any case and with `_` or `-` between words, as in `db_password`, `GITHUB_TOKEN`,
 * `clientSecret` or `--api-key`.
 */
export const CREDENTIAL_KEY_SOURCE = String.raw`(?<![A-Za-z0-9])[A-Za-z0-9_.-]*?(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|secret[_-]?key)`;

/**
 * The definite credential formats, in claim order. The names are the vocabulary a
 * scrub report shows and an acceptance is named by. `docs/decisions.md` (D50) lists
 * each format with its issuer, shape and published source, and
 * `tests/scrubber-properties.test.ts` generates every row (P2).
 */
export const SECRET_RULES: readonly SecretRule[] = [
  {
    name: "private key",
    plural: "private keys",
    tier: "definite",
    // A fence whose label ends in PRIVATE KEY or PRIVATE KEY BLOCK, with any label in
    // capitals and digits before it (RFC 7468, RFC 4880, OpenSSH). With its matching
    // END fence the whole block is one span; a lone END fence is a finding of its own.
    pattern: new RegExp(
      `${PEM_DASHES}BEGIN ([A-Z0-9 ]*${PRIVATE} KEY(?: BLOCK)?)${PEM_DASHES}` +
        `(?:(?:(?!${PEM_DASHES})[\\s\\S])*${PEM_DASHES}END \\1${PEM_DASHES})?` +
        `|${PEM_DASHES}END [A-Z0-9 ]*${PRIVATE} KEY(?: BLOCK)?${PEM_DASHES}`,
    ),
  },
  {
    name: "api token",
    plural: "api tokens",
    tier: "definite",
    pattern: ISSUER_TOKEN,
    confirm: (match) => match.groups?.["composable"] === undefined || hasStrongRun(match[0]),
  },
  {
    name: "json web token",
    plural: "json web tokens",
    tier: "definite",
    pattern: new RegExp(String.raw`(?<![A-Za-z0-9_-])${JWT_SOURCE}`),
  },
  {
    name: "authorization header",
    plural: "authorization headers",
    tier: "definite",
    // With the header name written out, the value after an optional scheme word must
    // be a credential by shape: a JWT, an issuer token, a strong run, framed Base64,
    // or a Basic pair. With only the scheme word, Bearer needs the first four and
    // Basic needs the pair. A word after the name or the scheme is never enough.
    pattern: new RegExp(
      String.raw`(?<![A-Za-z0-9_-])(?:(?<header>authorization)["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token|digest)\s+)?|(?<scheme>bearer|basic)\s+["']?)(?<value>[A-Za-z0-9._~+/=-]+)`,
      "i",
    ),
    confirm: (match) => {
      const groups = match.groups ?? {};
      const value = valueBody(groups["value"] ?? "");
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
    // a value glued to `=` with no space on either side. Placeholders name where the
    // secret lives and are not one. A key followed by a colon and a bare word is not
    // this rule's: that is the scrubber's possible `credential value`.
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
    // authority counts: an at sign after the first `/`, `?` or `#` is path or query.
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

/** What `matchRules` reads from a rule: its name, its pattern and its evidence check. */
export type MatchableRule = Pick<SecretRule, "name" | "pattern" | "confirm">;

/** One counted match: which rule, and the span of text it claimed. Never the text. */
export type RuleMatch = { rule: string; start: number; end: number };

/** The same pattern with `g`, so `lastIndex` is this scan's own. */
function globalOf(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
}

/**
 * Every counted match of `rules` in `text`, in text order. The text is scanned whole,
 * so a value on the line after its key is a match. A candidate `confirm` refuses does
 * not count, and the scan resumes one character on, so a refused candidate cannot hide
 * a real one that starts inside it. A match overlapping a span an earlier rule claimed
 * is dropped: one span, one class.
 */
export function matchRules(text: string, rules: readonly MatchableRule[]): RuleMatch[] {
  const claimed: RuleMatch[] = [];
  for (const rule of rules) {
    const pattern = globalOf(rule.pattern);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (end === start || (rule.confirm !== undefined && !rule.confirm(match))) {
        pattern.lastIndex = start + 1;
        continue;
      }
      if (!claimed.some((other) => start < other.end && other.start < end)) claimed.push({ rule: rule.name, start, end });
    }
  }
  return claimed.sort((a, b) => a.start - b.start);
}
