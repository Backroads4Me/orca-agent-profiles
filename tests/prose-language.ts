// The prose language L of property P1 (amendment 65, D50), as a seeded generator.
//
// L is ordinary English as a team's guidance writes it: dictionary words in any
// capitalisation, numbers, dotted versions, short letter-and-digit words (`v2`,
// `sha256`, `es2022`), kebab, snake and slash compounds of those, and `Word: Word`
// pairs, separated by spaces and the sentence punctuation `. , ; : ! ? ( ) -`, with
// sentences sometimes on separate lines.
//
// L holds no `=`, no quote, no backtick, no `@`, no `://`, no `+`, no run of five
// dashes, no `eyJ...eyJ`, and no run of 20 letters and digits with a digit in it
// (a glued letter-and-digit word stays under 20 characters). Every definite rule
// needs one of those, an issuer prefix no English word spells, or an exact host fact,
// so no sentence of L can produce a definite finding. The generator makes that a
// property a test checks rather than a corpus a reviewer extends.
//
// The word list is seeded by the prose corpus, so the language sits where real
// guidance sits, and it carries every English word a definite rule mentions -
// including `sk`, `org`, `live`, `test`, `github`, `pat` and `ant`, which spell the
// composable issuer prefixes - plus the longest words in the language, placed straight
// after those prefixes often.
//
// The other issuer prefixes (`rk_live_`, `ghp_`, `glpat-`, `xoxb-`, `AKIA`, `ya29.`)
// are spelled by no English word, so they are not words of L and the generator never
// writes them: ordinary English cannot reach them at all. A sentence that names one
// on purpose, followed by a word (`rk_live_internationalization`), is still not
// definite, because a body of letters alone carries no evidence (amendment 73); that
// is held by `tests/scrubber.test.ts`, not by P1.
//
// No dependency: a 32-bit seeded generator, so a failure names a seed that replays it.

import { corpusEntries } from "./prose-corpus.ts";

/** A seeded uniform generator in [0, 1): mulberry32. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every English word a definite rule mentions or an issuer prefix can be spelled from. */
export const RULE_WORDS = [
  "password", "secret", "token", "key", "api", "access", "private", "client",
  "authorization", "bearer", "basic", "digest", "begin", "end", "block",
  "sk", "live", "test", "github", "pat", "ant", "proj", "admin", "org",
  "version", "home", "users", "orca", "bots", "asia",
] as const;

/** The longest words, so a compound can put 20 or more letters after a prefix. */
export const LONG_WORDS = [
  "internationalization", "counterrevolutionaries", "uncharacteristically",
  "electroencephalographs", "antidisestablishmentarianism", "incomprehensibilities",
] as const;

/** The words of L: the corpus's words, the rules' words and the long words. */
export function languageWords(): string[] {
  const words = new Set<string>([...RULE_WORDS, ...LONG_WORDS]);
  for (const { text } of corpusEntries()) {
    for (const word of text.match(/[A-Za-z]+/g) ?? []) words.add(word.toLowerCase());
  }
  return [...words].sort();
}

/** The key words a `Word: Word` pair opens with. */
const PAIR_KEYS = [
  "password", "secret", "token", "api key", "api_key", "access key", "private key",
  "client secret", "authorization", "bearer", "basic", "version", "home", "key",
] as const;

const PUNCTUATION = [".", ",", ";", ":", "!", "?"] as const;

/** One generator of L sentences over one seed. */
export function proseGenerator(seed: number): () => string {
  const random = seeded(seed);
  const words = languageWords();
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const integer = (max: number): number => Math.floor(random() * max);

  const capitalised = (word: string): string => {
    const roll = random();
    if (roll < 0.5) return word;
    if (roll < 0.75) return word.charAt(0).toUpperCase() + word.slice(1);
    if (roll < 0.9) return word.toUpperCase();
    return [...word].map((char) => (random() < 0.5 ? char.toUpperCase() : char)).join("");
  };
  const number = (): string => String(integer(10 ** (1 + integer(12))));
  const version = (): string => Array.from({ length: 2 + integer(3) }, () => String(integer(300))).join(".");
  const glued = (): string => {
    // A short word and a number, under 20 characters together: `v2`, `sha256`.
    const word = pick(words.filter((each) => each.length <= 10));
    const digits = String(integer(100000));
    const token = random() < 0.5 ? word + digits : digits + word;
    return capitalised(token.slice(0, 19));
  };
  const plain = (): string => capitalised(random() < 0.05 ? pick(LONG_WORDS) : pick(words));
  const part = (): string => {
    const roll = random();
    if (roll < 0.7) return plain();
    if (roll < 0.8) return number();
    if (roll < 0.9) return version();
    return glued();
  };
  const compound = (): string => {
    const joiner = pick(["-", "_", "/"]);
    const parts = Array.from({ length: 2 + integer(3) }, part);
    // Put the words that spell issuer prefixes first often, so `sk-...`, `sk_live_...`
    // and `github_pat_...` compounds really occur, and half the time put a long word
    // straight after the prefix, which is the boundary amendment 73 draws.
    if (random() < 0.3) {
      const prefix = pick([["sk"], ["sk", "live"], ["sk", "test"], ["sk", "org", "live"], ["github", "pat"], ["sk", "ant"], ["sk", "proj"]]);
      parts.unshift(...prefix, ...(random() < 0.5 ? [pick(LONG_WORDS)] : []));
    }
    if (random() < 0.3) parts.push(pick(LONG_WORDS));
    return parts.join(joiner);
  };
  const token = (): string => {
    const roll = random();
    if (roll < 0.55) return plain();
    if (roll < 0.62) return number();
    if (roll < 0.69) return version();
    if (roll < 0.76) return glued();
    if (roll < 0.9) return compound();
    if (roll < 0.95) return `(${plain()})`;
    return `${capitalised(pick(PAIR_KEYS))}: ${pick([plain, compound, version, glued, number])()}`;
  };

  const sentence = (): string => {
    const out: string[] = [];
    if (random() < 0.3) out.push(`${capitalised(pick(PAIR_KEYS))}:`);
    const length = 2 + integer(14);
    for (let at = 0; at < length; at++) {
      let next = token();
      if (random() < 0.15) next += pick(PUNCTUATION);
      out.push(next);
      if (random() < 0.04) out.push("-");
      // A scheme word followed straight by something, the way a header reads.
      if (random() < 0.05) out.push(capitalised(pick(["bearer", "basic", "token", "digest"])), token());
    }
    return out.join(" ") + pick(PUNCTUATION);
  };

  return () => {
    const count = 1 + integer(3);
    return Array.from({ length: count }, sentence).join(random() < 0.3 ? "\n" : " ");
  };
}

/** `count` samples of L from one seed. */
export function proseSamples(seed: number, count: number): string[] {
  const next = proseGenerator(seed);
  return Array.from({ length: count }, next);
}
