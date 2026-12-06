// The one set of secret-shape rules, shared by the export scrubber (`scrubber.ts`)
// and the privacy gate (`dev/privacy-gate.ts`).
//
// These read the shape of a value rather than a name, so both consumers match them
// on raw lines only: the normalisation the gate applies to catch split names destroys
// the structure these depend on. Keeping one copy is what stops the two consumers
// drifting apart, which is how a scrubber silently loses a class it used to cover.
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

/**
 * A path-shaped literal that matches in any spelling: forward or back slash, single or
 * doubled. It is anchored so a longer word is not caught, and it never requires a
 * trailing separator, so a root at the end of a line still matches.
 */
export function pathRe(literal: string): RegExp {
  const body = escapeRe(literal).replace(/\//g, String.raw`[/\\]{1,2}`);
  return new RegExp(String.raw`(?<![\w~.-])${body}(?![\w-])`, "i");
}

/** One secret-shape rule: a stable class name and the pattern that finds it. */
export type SecretRule = {
  /** The class a report shows. Stable: accepted findings are named by it. */
  name: string;
  pattern: RegExp;
};

/** The `-----` that frames a PEM block, assembled so no scanner sees it here. */
const PEM_DASHES = chars(45, 45, 45, 45, 45);
/** The word PRIVATE, assembled for the same reason. */
const PRIVATE = chars(80, 82, 73, 86, 65, 84, 69);

/**
 * The secret classes. Names are the vocabulary a scrub report shows and an accepted
 * finding is named by, so they are part of the contract with the surfaces.
 */
export const SECRET_RULES: readonly SecretRule[] = [
  {
    name: "private key",
    // A PEM private key block. The marker is assembled so no file carrying this
    // rule holds a line a key scanner would flag.
    pattern: new RegExp(PEM_DASHES + "BEGIN [A-Z ]*" + PRIVATE + " KEY" + PEM_DASHES),
  },
  {
    name: "api token",
    // Each issuer's prefix with the separator it really prints (`sk-`, `sk_live_`,
    // `ghp_`, `xoxb-`, `ya29.`), or a fixed-length body where the issuer uses no
    // separator (`AKIA`, `AIza`). A bare prefix followed by any long word would also
    // match camelCase identifiers such as `skipEmptyWhenToUse`, which the plugin's
    // own schema is full of.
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
    pattern: new RegExp(
      String.raw`\b(password|passwd|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|bearer)\b["']?\s*[:=]\s*["']?[A-Za-z0-9+/_=-]{12,}`,
      "i",
    ),
  },
  {
    name: "ipv4 address",
    pattern: new RegExp(String.raw`\b\d{1,3}(?:\.\d{1,3}){3}\b`),
  },
  {
    name: "url credentials",
    // Userinfo in a URL authority, a user and an optional password between the
    // scheme's `//` and an at sign, carries an account and often a password. Only
    // the authority counts: an at sign after the first `/`, `?` or `#` belongs to
    // the path or query, as in a registry URL for a scoped package, and is not a
    // credential.
    pattern: new RegExp(String.raw`\b[A-Za-z][A-Za-z0-9+.-]*://[^\s/?#@]+@`),
  },
  {
    name: "email or ssh target",
    // A local part, an at sign and a host. A host with no dot is a valid ssh target,
    // so the domain needs no dot, and a path after the host, as in an `ssh://` URL,
    // still leaves a target. The first host label must hold a letter, so a pinned
    // package spec (a name, an at sign, a version) is not read as an address; an IP
    // host is the ipv4 rule's to catch. The match may not stop inside a longer word.
    pattern: new RegExp(
      String.raw`\b[A-Za-z0-9._%+-]+@(?=[A-Za-z0-9-]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*(?![\w-])`,
    ),
  },
] as const;

/** The class name of a secret rule by name, so a caller can ask for one rule. */
export function secretRule(name: string): SecretRule {
  const found = SECRET_RULES.find((rule) => rule.name === name);
  if (found === undefined) throw new Error(`secret-rules: no secret rule named "${name}"`);
  return found;
}

/** The bot folder under the Orca root, assembled from code points: see chars(). */
export function botFolderLiteral(): string {
  return chars(126, 47, 46, 111, 114, 99, 97, 47, 98, 111, 116, 115);
}

/** The rule for a bot folder under the Orca data directory, in any spelling. */
export function botFolderPathRe(): RegExp {
  return pathRe(botFolderLiteral());
}
