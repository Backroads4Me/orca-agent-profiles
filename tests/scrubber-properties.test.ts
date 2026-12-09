// The scrubber's generated properties (amendments 65-67, D50).
//
//   P1 - prose cannot block. A seeded generator over the prose language L
//        (`tests/prose-language.ts`) produces 20,000 samples; none may produce a
//        definite finding in the scrubber or a shared-format finding in the gate.
//   P2 - every claimed format is caught, wherever it sits. Each row of the D50
//        coverage table generates bodies in its published alphabet, at its published
//        length and at the rule's floor, and places each in a fixed set of contexts;
//        each placement is exactly one definite finding of the row's class.
//   P5 - definite parity. The scrubber and the gate return the same shared-format
//        findings on the same text, multiline text included.
//
// The coverage table is read from `dev-docs/decisions.md`, so a row added there without a
// generator, or a generator with no row, fails here. Every fixture is generated at run
// time, so this file carries no secret shape for the gate to find.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { scrubValue } from "../src/shared/scrubber.ts";
import { chars, hasStrongRun, SECRET_RULES } from "../src/shared/secret-rules.ts";
import { credentialRules, scanText } from "../dev/privacy-gate.ts";
import { corpusEntries } from "./prose-corpus.ts";
import { proseSamples, seeded } from "./prose-language.ts";

const UNIX_HOME = chars(47, 104, 111, 109, 101);
const AT = chars(64);
/** Invented host facts: none of them is a word of L. */
const HOST = { home: `${UNIX_HOME}/traveller`, hostName: "zz-buildbox-9", userName: "zedwalker" };
const SHARED = new Set(SECRET_RULES.map((rule) => rule.name));

/** `class xN` for each definite finding the scrubber made. */
function scrubberDefinite(text: string): string[] {
  return scrubValue("members.0.instructions", text, HOST)
    .findings.filter((finding) => finding.tier === "definite")
    .map((finding) => `${finding.rule} x${finding.count}`);
}

/** `class xN` for each shared-format finding the gate made, in shared-rule order. */
function gateShared(text: string): string[] {
  const counts = new Map<string, number>();
  for (const finding of scanText("x", text, credentialRules())) counts.set(finding.rule, (counts.get(finding.rule) ?? 0) + 1);
  return SECRET_RULES.filter((rule) => counts.has(rule.name)).map((rule) => `${rule.name} x${counts.get(rule.name)}`);
}

// ---------------------------------------------------------------------------- P1

/** The seed P1 runs under; `APS_P1_SEED` reruns it under another. */
const P1_SEED = Number(process.env["APS_P1_SEED"] ?? 62);

test(`P1: no sample of ordinary English blocks, in the scrubber or the gate (seed ${P1_SEED}, 20,000 samples)`, () => {
  const samples = proseSamples(P1_SEED, 20_000);
  const blocked: string[] = [];
  let possible = 0;
  for (const text of samples) {
    const report = scrubValue("members.0.instructions", text, HOST);
    for (const finding of report.findings) {
      if (finding.tier === "definite") blocked.push(`scrubber ${finding.rule}: ${JSON.stringify(text)}`);
      else possible += 1;
    }
    for (const finding of scanText("x", text, credentialRules())) blocked.push(`gate ${finding.rule}: ${JSON.stringify(text)}`);
  }
  assert.deepEqual(blocked.slice(0, 5), [], `${blocked.length} samples of L blocked; each is a bug by definition`);

  // The generator reaches the boundary it is meant to test, so a clean run means
  // something: the rules' own words, framed the way a header or a prefix would be.
  const reach = (pattern: RegExp) => samples.filter((text) => pattern.test(text)).length;
  assert.ok(reach(/authorization: \S/i) > 500, "Authorization: followed by a word");
  assert.ok(reach(/(?:password|secret|token|api.key): \S/i) > 1000, "a credential word, a colon and a word");
  assert.ok(reach(/\bbearer \S/i) > 500 && reach(/\bbasic \S/i) > 500, "a scheme word followed by a word");
  assert.ok(reach(/\bsk[-_]\S/i) > 500 && reach(/sk_(?:live|test)_/i) > 50 && reach(/github_pat_/i) > 50, "issuer prefixes spelled from words");
  // Amendment 73: the long words must sit straight after a prefix, not merely somewhere
  // in the sentence, or a clean run proves nothing about the issuer bodies.
  assert.ok(reach(/(?:sk_(?:org_)?(?:live|test)_|github_pat_|sk-ant-|sk-proj-|sk-)[A-Za-z]{20,}/i) > 1000, "a long word straight after a word-spelled prefix");
  assert.ok(reach(/sk_(?:live|test)_[A-Za-z]{20,}/i) > 100 && reach(/github_pat_[A-Za-z]{20,}/i) > 100 && reach(/sk-ant-[A-Za-z]{20,}/i) > 100, "after each prefix");
  assert.ok(possible > 1000, `the possible tier fires on L (${possible} findings): L is not a sanitised language`);
});

test("P1 seeds: every entry of the prose corpus is free of definite findings in both consumers", () => {
  const entries = corpusEntries();
  assert.ok(entries.length >= 50, "the corpus seeds the generator");
  for (const { kind, text } of entries) {
    assert.deepEqual(scrubberDefinite(text), [], `${kind}: ${JSON.stringify(text)}`);
    assert.deepEqual(gateShared(text), [], `${kind}: ${JSON.stringify(text)} in the gate`);
  }
  assert.deepEqual(scrubberDefinite(entries.map((entry) => entry.text).join("\n")), [], "the corpus as one field");
});

// ---------------------------------------------------------------------------- P2

const BASE62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const BASE64URL = `${BASE62}-_`;
const UPPER_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

type Random = () => number;
const pick = <T>(random: Random, list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
const draw = (random: Random, alphabet: string, length: number): string =>
  Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]!).join("");

/**
 * A body for a row whose claimed shape needs a digit or a symbol (amendment 73): drawn
 * from the issuer's alphabet, then, only if the draw is letters alone, one character
 * is redrawn as a digit. D50 states the measured share of real bodies that are letters
 * alone, which is the part of the published format the definite tier does not claim.
 */
function withEvidence(random: Random, body: string): string {
  if (/[^A-Za-z]/.test(body)) return body;
  const at = Math.floor(random() * body.length);
  return body.slice(0, at) + draw(random, "0123456789", 1) + body.slice(at + 1);
}
/** `withEvidence` over a fresh draw. */
const evidenced = (random: Random, alphabet: string, length: number): string => withEvidence(random, draw(random, alphabet, length));

/**
 * A body for a row whose claimed shape includes a strong run: drawn from the issuer's
 * alphabet, then, only if the draw holds no run of 20 letters and digits with a digit,
 * its first 20 characters are redrawn so it does. D50 states the measured share of
 * real bodies that lack one, which is the part of the published format not claimed.
 */
function withStrongRun(random: Random, body: string): string {
  if (hasStrongRun(body)) return body;
  const run = draw(random, BASE62, 19) + draw(random, "0123456789", 1);
  return run + body.slice(20);
}

/** Standard Base64 of ASCII text, written out so no Node API is needed for the shape. */
function base64(text: string): string {
  return Buffer.from(text, "latin1").toString("base64");
}
function base64url(text: string): string {
  return Buffer.from(text, "latin1").toString("base64url");
}

/** A JSON Web Token with random claims and a random signature. */
function jwt(random: Random, signatureLength: number): string {
  const header = base64url(JSON.stringify({ alg: pick(random, ["HS256", "RS256", "none"]), typ: "JWT" }));
  const claims = base64url(JSON.stringify({ sub: draw(random, BASE62, 8), iat: Math.floor(random() * 2e9) }));
  return `${header}.${claims}.${draw(random, BASE64URL, signatureLength)}`;
}

/** A value prose cannot write that is not a placeholder: lowercase and a digit guaranteed. */
function opaque(random: Random, alphabet: string, length: number): string {
  return draw(random, "abcdefghijklmnopqrstuvwxyz", 1) + draw(random, alphabet, Math.max(0, length - 2)) + draw(random, "0123456789", 1);
}

type Row = { class: string; samples: (random: Random) => string[]; contexts: "token" | "frame" };

/** Where a token is placed (the ruling's context set, section 5). */
const TOKEN_CONTEXTS: [string, (text: string) => string][] = [
  ["sentence start", (text) => `${text} goes in the vault.`],
  ["sentence middle", (text) => `Rotate ${text} every week.`],
  ["sentence end", (text) => `The deploy step reads ${text}`],
  ["after a colon", (text) => `Use: ${text}`],
  ["in double quotes", (text) => `Set it to "${text}" today.`],
  ["in single quotes", (text) => `Set it to '${text}' today.`],
  ["in backticks", (text) => `Set it to \u0060${text}\u0060 today.`],
  ["in parentheses", (text) => `The old one (${text}) expired.`],
  ["before a full stop", (text) => `It was ${text}.`],
  ["on its own line", (text) => `First line\n${text}\nlast line`],
  ["inside a home path", (text) => `${UNIX_HOME}/x/${text}`],
  ["inside a URL", (text) => `https://example.com/v1/${text}?page=2`],
  ["beside an email", (text) => `${text} ops${AT}example.com`],
];

/** Where a frame (a format that carries its own syntax) is placed. */
const FRAME_CONTEXTS: [string, (text: string) => string][] = [
  ["sentence start", (text) => `${text} then restart.`],
  ["sentence middle", (text) => `Before ${text} after.`],
  ["sentence end", (text) => `It reads ${text}`],
  ["on its own line", (text) => `First line\n${text}\nlast line`],
  ["in parentheses", (text) => `See (${text}) there.`],
  ["before a full stop", (text) => `It is ${text}.`],
];

const CREDENTIAL_KEYS = ["password", "db_password", "GITHUB_TOKEN", "clientSecret", "api_key", "apiKey", "x-api-key", "AWS_SECRET_ACCESS_KEY", "private_key", "passwd", "secret", "SECRET_KEY"];
const QUOTED_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,!#%&*+/:;?^_~-";
const GLUED_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#%&*+./:;?^_~-";
const AUTH = chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110);
const DASHES = chars(45, 45, 45, 45, 45);
const PRIVATE = chars(80, 82, 73, 86, 65, 84, 69);

/** A Basic credential: Base64 of `user:pass`, at least six bytes. */
function basicPair(random: Random): string {
  return base64(`${draw(random, BASE62, 2 + Math.floor(random() * 7))}:${draw(random, `${BASE62}!#%&*.-_`, 3 + Math.floor(random() * 14))}`);
}
/** Canonical Base64 carrying `+` or `=`, at least 20 characters. */
function framedBase64(random: Random): string {
  for (;;) {
    const value = base64(draw(random, chars(...Array.from({ length: 256 }, (_, at) => at)), 15 + Math.floor(random() * 30)));
    if (/[+=]/.test(value)) return value;
  }
}
/** A strong-run opaque token: letters and digits, a digit guaranteed. */
const strongToken = (random: Random, length: number): string => withStrongRun(random, draw(random, BASE62, length));
const scheme = (random: Random, word: string): string => pick(random, [word, word.toLowerCase(), word.toUpperCase()]);

/** The coverage table's rows: class, how a body is drawn, and where it is placed. */
const ROWS: Record<string, Row> = {
  "github-classic": {
    class: "api token",
    contexts: "token",
    samples: (r) => [
      `${pick(r, ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"])}${evidenced(r, BASE62, 36)}`,
      `${pick(r, ["ghp_", "gho_", "ghu_", "ghs_", "ghr_"])}${evidenced(r, BASE62, 20)}`,
      `${pick(r, ["ghp-", "gho-", "ghs-"])}${evidenced(r, BASE62, 36)}`,
    ],
  },
  "github-installation-jwt": {
    class: "api token",
    contexts: "token",
    samples: (r) => [`ghs_${draw(r, "0123456789", 1 + Math.floor(r() * 9))}_${jwt(r, 43)}`, `ghs_${draw(r, "0123456789", 1 + Math.floor(r() * 9))}_${jwt(r, 86)}`],
  },
  "github-fine-grained": {
    class: "api token",
    contexts: "token",
    samples: (r) => [`github_pat_${withStrongRun(r, `${draw(r, BASE62, 22)}_${draw(r, BASE62, 59)}`)}`, `github_pat_${strongToken(r, 20)}`, `github-pat-${strongToken(r, 20)}`],
  },
  "gitlab-token": {
    class: "api token",
    contexts: "token",
    samples: (r) => {
      const prefix = pick(r, ["glpat", "gloas", "gldt", "glrt", "glrtr", "glcbt", "gljsrt", "glptt", "glft", "glimt", "glagent", "glwt", "glsoat", "glffct"]);
      return [`${prefix}-${evidenced(r, `${BASE62}-_`, 20)}`, `${prefix}-${evidenced(r, `${BASE62}-_`, 26)}`, `glpat_${evidenced(r, BASE62, 20)}`];
    },
  },
  "aws-access-key": {
    class: "api token",
    contexts: "token",
    samples: (r) => {
      const prefix = pick(r, ["AKIA", "ASIA", "ABIA", "ACCA"]);
      return [`${prefix}${evidenced(r, UPPER_DIGITS, 16)}`, `${prefix}${evidenced(r, UPPER_DIGITS, 12)}`, `${prefix}${evidenced(r, UPPER_DIGITS, 12 + Math.floor(r() * 113))}`];
    },
  },
  "google-api-key": { class: "api token", contexts: "token", samples: (r) => [`AIza${evidenced(r, BASE64URL, 35)}`] },
  "google-oauth-token": {
    class: "api token",
    contexts: "token",
    samples: (r) => [`ya29.${evidenced(r, BASE64URL, 20)}`, `ya29.${evidenced(r, BASE64URL, 120)}`, `ya29.c.${evidenced(r, BASE64URL, 140)}`],
  },
  "slack-token": {
    class: "api token",
    contexts: "token",
    samples: (r) => [
      `${pick(r, ["xoxb-", "xoxp-", "xoxa-", "xoxr-", "xoxs-", "xoxe.xoxb-", "xoxe.xoxp-"])}${draw(r, "0123456789", 12)}-${draw(r, "0123456789", 13)}-${draw(r, BASE62, 24)}`,
      `${pick(r, ["xapp-", "xoxe.xapp-"])}1-A${draw(r, UPPER_DIGITS, 10)}-${draw(r, "0123456789", 13)}-${draw(r, "0123456789abcdef", 64)}`,
      `${pick(r, ["xwfp-", "xoxe-"])}1-${evidenced(r, `${BASE62}-`, 40)}`,
      `${pick(r, ["xoxb-", "xoxp-", "xoxb_"])}${evidenced(r, `${BASE62}-`, 20)}`,
    ],
  },
  "stripe-secret-key": {
    class: "api token",
    contexts: "token",
    samples: (r) => [
      `sk_${pick(r, ["live", "test", "org_live", "org_test", "org"])}_${strongToken(r, 24)}`,
      `sk_${pick(r, ["live", "test"])}_${strongToken(r, 99)}`,
      `sk_live_${strongToken(r, 20)}`,
      `sk-org-live-${strongToken(r, 24)}`,
    ],
  },
  "stripe-restricted-key": {
    class: "api token",
    contexts: "token",
    samples: (r) => [`rk_${pick(r, ["live", "test"])}_${evidenced(r, BASE62, 24)}`, `rk_live_${evidenced(r, BASE62, 20)}`, `rk-live-${evidenced(r, BASE62, 24)}`],
  },
  "openai-key": {
    class: "api token",
    contexts: "token",
    samples: (r) => [
      `sk-${strongToken(r, 48)}`,
      `sk-${strongToken(r, 20)}`,
      `sk_${strongToken(r, 20)}`,
      `sk-proj-${withStrongRun(r, draw(r, BASE64URL, 156))}`,
      `sk_proj_${strongToken(r, 24)}`,
      `sk-svcacct-${withStrongRun(r, draw(r, BASE64URL, 74))}`,
      `sk-admin-${withStrongRun(r, draw(r, BASE64URL, 74))}`,
    ],
  },
  "anthropic-key": {
    class: "api token",
    contexts: "token",
    samples: (r) => [`sk-ant-api03-${withStrongRun(r, draw(r, BASE64URL, 93))}AA`, `sk-ant-${strongToken(r, 20)}`, `sk_ant_${strongToken(r, 20)}`],
  },
  "private-key": {
    class: "private key",
    contexts: "frame",
    samples: (r) => {
      const label = pick(r, ["", "RSA ", "EC ", "DSA ", "OPENSSH ", "ENCRYPTED ", "PKCS8 ", "PGP "]);
      const tail = label === "PGP " ? " BLOCK" : "";
      const name = pick(r, [`${label}${PRIVATE} KEY${tail}`, "PGP SECRET KEY BLOCK"]);
      // A lowercased fence is still a key (RFC 7468 labels are uppercase by convention only).
      const cased = r() < 0.25 ? name.toLowerCase() : name;
      const fence = (word: string) => `${DASHES}${r() < 0.25 ? word.toLowerCase() : word} ${cased}${DASHES}`;
      const body = Array.from({ length: 3 }, () => draw(r, `${BASE62}+/`, 64)).join("\n");
      return [fence("BEGIN"), `${fence("BEGIN")}\n${body}\n${fence("END")}`, fence("END")];
    },
  },
  "json-web-token": { class: "json web token", contexts: "token", samples: (r) => [jwt(r, 43), jwt(r, 0)] },
  "authorization-header": {
    class: "authorization header",
    contexts: "frame",
    samples: (r) => {
      const name = scheme(r, AUTH);
      const sep = pick(r, [": ", ":", "=", ": \""]);
      return [
        `${name}${sep}${scheme(r, pick(r, ["Bearer", "Token", "Digest"]))} ${strongToken(r, 20 + Math.floor(r() * 40))}`,
        `${name}${sep}${strongToken(r, 32)}`,
        `${name}${sep}${scheme(r, "Bearer")} ${framedBase64(r)}`,
        `${name}${sep}${scheme(r, "Basic")} ${basicPair(r)}`,
      ];
    },
  },
  "bearer-value": {
    class: "authorization header",
    contexts: "frame",
    samples: (r) => [`${scheme(r, "Bearer")} ${framedBase64(r)}`, `${scheme(r, "Bearer")} ${strongToken(r, 20 + Math.floor(r() * 40))}`],
  },
  "basic-value": { class: "authorization header", contexts: "frame", samples: (r) => [`${scheme(r, "Basic")} ${basicPair(r)}`] },
  "credential-pair-quoted": {
    class: "credential pair",
    contexts: "frame",
    samples: (r) => {
      const quote = pick(r, ['"', "'"]);
      return [`${pick(r, CREDENTIAL_KEYS)}${pick(r, [" = ", "=", ": ", ":"])}${quote}${opaque(r, QUOTED_ALPHABET, 1 + Math.floor(r() * 30))}${quote}`];
    },
  },
  "credential-pair-glued": {
    class: "credential pair",
    contexts: "frame",
    samples: (r) => [`${pick(r, CREDENTIAL_KEYS)}=${opaque(r, GLUED_ALPHABET, 2 + Math.floor(r() * 30))}`],
  },
  "url-credentials": {
    class: "url credentials",
    contexts: "frame",
    samples: (r) => [
      `${pick(r, ["https", "git+ssh", "postgres", "redis", "ftp"])}://${draw(r, `${BASE62}._-`, Math.floor(r() * 10))}:${opaque(r, `${BASE62}._~!*-`, 2 + Math.floor(r() * 20))}${AT}db.example.com/x`,
    ],
  },
};

type CoverageRow = { id: string; class: string; issuer: string; shape: string; source: string };

/** The coverage table's rows and source-tag URL index as `dev-docs/decisions.md` writes them. */
function coverageTable(): { rows: Map<string, CoverageRow>; urls: Map<string, string> } {
  const doc = readFileSync(new URL("../dev-docs/decisions.md", import.meta.url), "utf8");
  const section = doc.slice(doc.indexOf("**D50"), doc.indexOf("**D20"));
  const rows = new Map<string, CoverageRow>();
  for (const line of section.split("\n")) {
    if (!line.startsWith("| `")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    assert.equal(cells.length, 5, `coverage row must have five columns: ${line}`);
    const [rawId = "", rowClass = "", issuer = "", shape = "", source = ""] = cells;
    const idMatch = /^`([a-z0-9-]+)`$/.exec(rawId);
    assert.ok(idMatch !== null, `unexpected coverage row id cell: ${rawId}`);
    rows.set(idMatch[1]!, { id: idMatch[1]!, class: rowClass, issuer, shape, source });
  }
  const urls = new Map<string, string>();
  for (const match of section.matchAll(/^\[([A-Z]\d+)\] `([^`]+)`/gm)) {
    urls.set(match[1]!, match[2]!);
  }
  return { rows, urls };
}

test("P2: the coverage table in dev-docs/decisions.md and the generators name the same rows, classes and citations", () => {
  const { rows, urls } = coverageTable();
  assert.ok(rows.size >= 15, `the coverage table was read (${rows.size} rows)`);
  assert.deepEqual([...rows.keys()].sort(), Object.keys(ROWS).sort(), "a generator per row, and a row per generator");
  const cited = new Set<string>();
  for (const [id, row] of Object.entries(ROWS)) {
    const entry = rows.get(id)!;
    assert.equal(entry.class, row.class, `${id}: the table and the test disagree on the class`);
    assert.ok(entry.issuer.length > 0 && entry.shape.length > 0 && entry.source.length > 0, `${id}: issuer, shape and source must be non-empty`);
    for (const match of entry.source.matchAll(/\[([A-Z]\d+)\]/g)) {
      const tag = match[1]!;
      assert.ok(urls.has(tag), `${id}: source tag [${tag}] has no URL in D50`);
      cited.add(tag);
    }
  }
  assert.deepEqual([...cited].sort(), [...urls.keys()].sort(), "every D50 source URL is cited in the coverage table");
  // Every shared class is claimed by at least one row: nothing shared goes unclaimed.
  assert.deepEqual([...new Set(Object.values(ROWS).map((row) => row.class))].sort(), [...SHARED].sort());
});

for (const [id, row] of Object.entries(ROWS)) {
  test(`P2: ${id} is one definite ${row.class} in every context, in both consumers`, () => {
    const random = seeded(0x5eed ^ id.length * 7919 ^ id.charCodeAt(0));
    const contexts = row.contexts === "token" ? TOKEN_CONTEXTS : FRAME_CONTEXTS;
    for (let round = 0; round < 40; round++) {
      for (const sample of row.samples(random)) {
        for (const [where, place] of contexts) {
          const text = place(sample);
          assert.deepEqual(scrubberDefinite(text), [`${row.class} x1`], `${id} ${where}: ${JSON.stringify(text)}`);
          assert.deepEqual(gateShared(text), [`${row.class} x1`], `${id} ${where} in the gate: ${JSON.stringify(text)}`);
        }
      }
    }
  });
}

// ---------------------------------------------------------------------------- P5

test("P5: the scrubber and the gate return the same shared-format findings on the same text", () => {
  const random = seeded(65);
  const prose = proseSamples(65, 400);
  const positives = Object.values(ROWS).flatMap((row) => row.samples(random));
  for (let at = 0; at < 400; at++) {
    // Prose with zero to three credentials dropped in, on one line or across lines.
    const pieces = [prose[at]!, ...Array.from({ length: at % 4 }, () => pick(random, positives))];
    const text = pieces.join(at % 2 === 0 ? "\n" : " and ");
    assert.deepEqual(gateShared(text), scrubberDefinite(text).filter((each) => SHARED.has(each.replace(/ x\d+$/, ""))), JSON.stringify(text));
  }
});
