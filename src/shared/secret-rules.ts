// The one set of secret-shape rules, and the one way of running them, shared by the
// export scrubber (`scrubber.ts`) and the privacy gate (`dev/privacy-gate.ts`).
//
// Both consumers call `matchRules` over whole text, never line by line, so a value
// written on the line after its key is found by both or by neither. Keeping the rules
// and the scan in one module is what stops the two consumers drifting apart, which is
// how a scrubber silently loses a class it used to cover.
//
// A rule is a candidate pattern plus, where prose can share the candidate's shape, a
// `confirm` check for the positive signal prose lacks: a token's mix of digits and
// letter cases, Base64 that decodes to a `user:pass` pair, an explicit header name, a
// quoted value, an octet no larger than 255, an account segment under a home root.
// The words `basic`, `bearer`, `secret` and `password` appear in ordinary guidance;
// the signal is what a secret carries and a sentence does not.
//
// One span of text is one finding. Rules run in the order `exportRules` lists them,
// and a match that overlaps a span an earlier rule already claimed is dropped, so a
// password-bearing URL is url credentials and not also an email address, and a path is
// one path class however many roots it contains. An owner deciding on a report never
// has to accept a second class for text they already accepted.
//
// This module is browser-safe: it imports nothing. It is part of the panel's graph
// because the export flow runs the scrubber from a panel control press.
//
// Every forbidden marker this file has to carry is assembled from code points, the
// way `dev/privacy-gate.ts` does it, so neither the raw scan nor the normalised scan
// reconstructs a secret shape from the rule definition itself.

/** Assemble a forbidden literal from code points. */
export function chars(...codePoints: number[]): string {
  return String.fromCodePoint(...codePoints);
}

/** Escape a literal for embedding in a RegExp source. */
export function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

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
  return new RegExp(String.raw`(?<![\w~.-])${body}(?![\w-])${PATH_TAIL}`, "i");
}

/**
 * A generic account root followed by an account segment, in any slash spelling. The
 * account segment is the positive signal: a bare root, an API route with a `{id}`
 * placeholder, or a drive root followed by an elision names nobody, while a root plus
 * a name names somebody's account. The drive lookbehind keeps a root from matching
 * the tail of a drive-rooted path, so a windows home path is never also a macOS one.
 */
function accountRootRe(root: string, flags: string, onAnyDrive = false): RegExp {
  const drive = onAnyDrive ? "[A-Za-z]:" : "";
  const body = drive + escapeRe(root).replace(/\//g, String.raw`[/\\]{1,2}`);
  const notADriveTail = String.raw`(?<!(?:^|[^\w])[A-Za-z]:)`;
  return new RegExp(
    String.raw`(?<![\w~.-])${notADriveTail}${body}[/\\]{1,2}[A-Za-z0-9][\w.-]*${PATH_TAIL}`,
    flags,
  );
}

/** One secret-shape rule: a stable class name, the candidate pattern, and its signal. */
export type SecretRule = {
  /** The class a report shows. Stable: accepted findings are named by it. */
  name: string;
  /** How the report words the class when more than one matched, so the line a
   *  user decides on does not read `2 ipv4 addresss`. */
  plural: string;
  /** The candidate shape. A `value` named group, when present, is what `confirm` reads. */
  pattern: RegExp;
  /** The positive signal a candidate must carry to count; absent, every candidate counts. */
  confirm?: (match: RegExpExecArray) => boolean;
};

/** Sentence punctuation that can close a value in prose and is not part of it. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;

/** A value with the sentence punctuation that may follow it taken off. */
export function valueBody(value: string): string {
  return value.replace(TRAILING_PUNCTUATION, "");
}

/**
 * Whether a value carries the character mix of generated material: a digit beside a
 * letter, or both letter cases. An English word, a kebab-case name, a snake-case
 * placeholder in capitals and a version number all lack it.
 */
export function mixedToken(value: string): boolean {
  const digit = /\d/.test(value);
  const upper = /[A-Z]/.test(value);
  const lower = /[a-z]/.test(value);
  return (digit && (upper || lower)) || (upper && lower);
}

/**
 * Whether a token body has the entropy of an issued token: a digit, or both letter
 * cases. Random base62 of the issuers' lengths almost always has both; a prose word
 * after a prefix has neither.
 */
function issuedBody(body: string): boolean {
  return /\d/.test(body) || (/[A-Z]/.test(body) && /[a-z]/.test(body));
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Decode canonical, padded Base64 to bytes, or null when the text is not that. */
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
 * Whether a value is the credential of HTTP Basic: canonical Base64 of printable
 * ASCII holding a colon, which is what `user:pass` encodes to. The decode is the
 * signal, so a short credential is caught at any length a pair can have.
 */
export function basicCredential(value: string): boolean {
  const bytes = decodeBase64(value);
  if (bytes === null || bytes.length < 3) return false;
  if (!bytes.every((byte) => byte >= 0x20 && byte < 0x7f)) return false;
  return bytes.includes(0x3a);
}

/** A JSON Web Token: three Base64url segments, the first two opening a JSON object. */
const JWT = /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]*$/;

/** The `-----` that frames a PEM block, assembled so no scanner sees it here. */
const PEM_DASHES = chars(45, 45, 45, 45, 45);
/** The word PRIVATE, assembled for the same reason. */
const PRIVATE = chars(80, 82, 73, 86, 65, 84, 69);

/** The issuers' prefixes that take a variable-length body, with their real separators. */
const ISSUER_PREFIX = /^(?:sk-(?:proj-)?|[sr]k_(?:live|test)_|gh[pousr]_|github_pat_|xox[abprs]-|ya29\.)/;

/** A value character for a credential pair: no whitespace, quote, dot or bracket. */
const PAIR_VALUE = String.raw`[A-Za-z0-9+/_=!@#$%^&*~-]+`;

/** An octet, 0 to 255, with no leading zero that would make it another number. */
const OCTET = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)`;

/**
 * The secret classes. Names are the vocabulary a scrub report shows and an accepted
 * finding is named by, so they are part of the contract with the surfaces. The order
 * is the claim order: an earlier rule's span wins an overlap.
 */
export const SECRET_RULES: readonly SecretRule[] = [
  {
    name: "private key",
    plural: "private keys",
    // A PEM private key block. The marker is assembled so no file carrying this
    // rule holds a line a key scanner would flag.
    pattern: new RegExp(PEM_DASHES + "BEGIN [A-Z ]*" + PRIVATE + " KEY" + PEM_DASHES),
  },
  {
    name: "api token",
    plural: "api tokens",
    // Each issuer's prefix with the separator it really prints, or a fixed-length
    // body where the issuer uses no separator (`AKIA`, `AIza`): the fixed length in
    // the issuer's alphabet is its own signal. A variable-length body must carry a
    // digit or both letter cases, so a prefix followed by a lowercase phrase is prose.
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
    confirm: (match) => {
      const token = match[0];
      if (!ISSUER_PREFIX.test(token)) return true;
      return issuedBody(token.replace(ISSUER_PREFIX, ""));
    },
  },
  {
    name: "authorization header",
    plural: "authorization headers",
    // Two forms. With the header name written out, any credential with a token's
    // character mix counts, from eight characters. With only a scheme word, the
    // value must prove itself: Bearer needs a JWT or a digit-and-letter token of 16
    // or more, and Basic needs Base64 that decodes to a `user:pass` pair. The words
    // `basic` and `bearer` followed by prose carry neither, so guidance survives.
    pattern: new RegExp(
      String.raw`\b(?:(?<header>authorization)\s*[:=]\s*["']?(?:(?:bearer|basic|token|digest)\s+)?|(?<scheme>bearer|basic)\s+["']?)(?<value>[A-Za-z0-9._~+/=-]+)`,
      "i",
    ),
    confirm: (match) => {
      const groups = match.groups ?? {};
      const value = valueBody(groups["value"] ?? "");
      if (groups["header"] !== undefined) return value.length >= 8 && mixedToken(value);
      const scheme = (groups["scheme"] ?? "").toLowerCase();
      if (scheme === "basic") return basicCredential(value);
      return JWT.test(value) || (value.length >= 16 && /\d/.test(value) && /[A-Za-z]/.test(value));
    },
  },
  {
    name: "credential pair",
    plural: "credential pairs",
    // A secret's key name, an assignment and a value. A quoted value of eight or more
    // is a value by construction; an unquoted one must carry a token's character mix,
    // which an English word or a kebab-case name does not. A `$` reference or a
    // capitalised placeholder names where the secret lives, not the secret.
    pattern: new RegExp(
      String.raw`\b(?:password|passwd|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret)\b["']?\s*[:=]\s*(?<quote>["']?)(?<value>${PAIR_VALUE})\k<quote>`,
      "i",
    ),
    confirm: (match) => {
      const groups = match.groups ?? {};
      const quoted = (groups["quote"] ?? "") !== "";
      const raw = groups["value"] ?? "";
      if (raw.startsWith("$")) return false;
      if (quoted) return raw.length >= 8 && !/^[A-Z0-9_]+$/.test(raw);
      const value = valueBody(raw);
      return value.length >= 8 && mixedToken(value);
    },
  },
  {
    name: "url credentials",
    plural: "url credentials",
    // Userinfo in a URL authority, a user and an optional password between the
    // scheme's `//` and an at sign, carries an account and often a password. Only
    // the authority counts: an at sign after the first `/`, `?` or `#` belongs to
    // the path or query, as in a registry URL for a scoped package, and is not a
    // credential.
    pattern: new RegExp(String.raw`\b[A-Za-z][A-Za-z0-9+.-]*://[^\s/?#@]+@`),
  },
  {
    name: "email or ssh target",
    plural: "email or ssh targets",
    // A local part, an at sign and a host. A host with no dot is a valid ssh target,
    // so the domain needs no dot, and a path after the host, as in an `ssh://` URL,
    // still leaves a target. The first host label must hold a letter, so a pinned
    // package spec (a name, an at sign, a version) is not read as an address; an IP
    // host is the ipv4 rule's to catch. The match may not stop inside a longer word.
    pattern: new RegExp(
      String.raw`\b[A-Za-z0-9._%+-]+@(?=[A-Za-z0-9-]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*(?![\w-])`,
    ),
  },
  {
    name: "ipv4 address",
    plural: "ipv4 addresses",
    // Four octets of 0 to 255, standing alone: not inside a longer dotted run, not
    // glued to a word, and not introduced as a version (`v`, `version`). A part over
    // 255 makes the string a version number, not an address.
    pattern: new RegExp(
      String.raw`(?<![\w.-])(?<!\bversions?\s{1,3})${OCTET}(?:\.${OCTET}){3}(?![\w-]|\.\d)`,
      "i",
    ),
  },
] as const;

/** The secret rule by name, so a caller can ask for one rule. Throws on an unknown name. */
export function secretRule(name: string): SecretRule {
  const found = SECRET_RULES.find((rule) => rule.name === name);
  if (found === undefined) throw new Error(`secret-rules: no secret rule named "${name}"`);
  return found;
}

/** The bot folder under the Orca root, assembled from code points: see chars(). */
export function botFolderLiteral(): string {
  return chars(126, 47, 46, 111, 114, 99, 97, 47, 98, 111, 116, 115);
}

/**
 * The bot-folder rule matches the bots subfolder under any Orca folder root, not
 * just the tilde form: a team file can carry the folder under any absolute root -
 * the owner's home, another account's home, or a service directory. Only a word
 * character before the dot is excluded, so a word that merely ends in the Orca
 * folder's name is not read as one.
 */
export function botFolderPathRe(): RegExp {
  return new RegExp(
    String.raw`(?<![\w.-])` +
      escapeRe(chars(46, 111, 114, 99, 97)) +
      String.raw`[/\\]{1,2}` +
      escapeRe(chars(98, 111, 116, 115)) +
      String.raw`(?![\w])` +
      PATH_TAIL,
    "i",
  );
}

/**
 * The path-shaped classes an export must not carry and the committed tree must not
 * hold: the bot folder under any Orca root, the owner's own home directory, and the
 * generic account roots that name somebody else's machine whatever the account is.
 * One builder serves both consumers, which is what keeps an export from passing a
 * weaker path set than the committed files already had to pass (D45).
 *
 * Each match runs to the end of its path, and the claim order makes one path one
 * class: a bot folder under a home directory reports as the bot folder, the owner's
 * home is not also a unix home path, and a drive-rooted windows path is never also a
 * macOS one. The macOS and unix roots are case-sensitive, as those file systems
 * spell them; the windows root is not, and sits on any drive letter.
 */
export function pathShapeRules(home: string): readonly SecretRule[] {
  const rules: SecretRule[] = [{ name: "bot folder path", plural: "bot folder paths", pattern: botFolderPathRe() }];
  const trimmed = home.trim();
  if (trimmed !== "") rules.push({ name: "home directory", plural: "home directories", pattern: pathRe(trimmed) });
  rules.push(
    // Generic roots, assembled from code points: see chars(). An account name under
    // one of these is somebody's account, so no per-account facts are needed.
    // The windows root is the profile folder on any drive letter.
    { name: "windows home path", plural: "windows home paths", pattern: accountRootRe(chars(47, 85, 115, 101, 114, 115), "i", true) },
    { name: "macOS home path", plural: "macOS home paths", pattern: accountRootRe(chars(47, 85, 115, 101, 114, 115), "") },
    { name: "unix home path", plural: "unix home paths", pattern: accountRootRe(chars(47, 104, 111, 109, 101), "") },
  );
  return rules;
}

/**
 * Every rule an export is scanned with and the committed tree is gated on, in claim
 * order: the secret shapes, then the path classes. The scrubber runs exactly this
 * list, and the gate runs exactly this list beside its own identity words; the
 * parity test holds both consumers to it in both directions.
 */
export function exportRules(home: string): readonly SecretRule[] {
  return [...SECRET_RULES, ...pathShapeRules(home)];
}

/** What `matchRules` reads from a rule: its name, its pattern and its signal. */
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
