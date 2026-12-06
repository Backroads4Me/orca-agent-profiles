// The export scrubber (brief 140-146, S5).
//
// A team file is shared through git and read on other machines, so the bytes an
// export writes must carry no private key, token, credential pair, URL
// credentials, email or ssh target, IP address, home-directory path or bot-folder
// path. Before any write, the scrubber scans every string that travels - the
// team's description, the lead's and every member's text, names and ids, and every
// fallback's `when` - and reports each match by class and count. The export refuses until every match is removed or
// explicitly accepted by the owner.
//
// Three rules the scrubber holds itself:
//
//   - A report carries class, field path, count and a digest of the field text,
//     never the matched value. The report is shown to a human and may be logged;
//     echoing a match would make the scrubber itself the leak.
//   - An acceptance is about the text it was given for. It names the field, the
//     class and the field text's digest, so editing the field, adding a second
//     match of an accepted class, or moving another member's text into the slot
//     leaves the acceptance stale and the finding unresolved.
//   - The rule set and the scan are the shared ones in `secret-rules.ts`, the same
//     ones the privacy gate runs, so the two consumers cannot drift into divergent
//     shapes. `tests/scrubber.test.ts` pins the gate and the scrubber against each
//     other in both directions.
//
// The prose in those fields is the team's guidance and must survive: sentences
// naming an agent, a model tier, a role, an algorithm or a version are not secrets,
// and `tests/prose-corpus.ts` is the corpus every rule must stay silent on.
//
// Browser-safe: this module imports nothing but its rule set, and the home
// directory it scrubs is supplied by the caller.

import { exportRules, matchRules, type SecretRule } from "./secret-rules.ts";

/** One string the export carries, named by where it sits in the team file. */
export type ScrubField = { path: string; text: string };

/** The host facts the path rules need. No reading of the environment here. */
export type ScrubHost = {
  /** The user's home directory, as an absolute path. */
  home: string;
};

/** One rule's matches inside one field: class, where, how many, and which text. Never what. */
export type ScrubFinding = {
  path: string;
  rule: string;
  count: number;
  /** `fieldDigest` of the whole field text the finding was made in. */
  digest: string;
};

/**
 * A finding the owner has decided is not private: this class, on this field, in this
 * exact field text. Build one from a finding with `acceptFinding`.
 */
export type ScrubAcceptance = {
  path: string;
  rule: string;
  digest: string;
};

/** What a scan found, with the report a surface shows before anything is removed. */
export type ScrubReport = {
  findings: ScrubFinding[];
  /** Matches per class across all fields, for the "what was found" summary. */
  counts: Record<string, number>;
  /** Whether the scan found nothing, which is the state a save may skip. */
  clean: boolean;
  /** Human-readable lines of `path: N class`; never carries a matched value. */
  summary(): string[];
};

/** Every rule the scrubber runs, in claim order: the shared export rule set. */
export function scrubRules(host: ScrubHost): SecretRule[] {
  return [...exportRules(host.home)];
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
 * Scan the strings an export carries. Each finding says the class, the field, the
 * count and the field text's digest; the matched text appears nowhere in the result.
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
      findings.push({ path: field.path, rule: rule.name, count, digest });
      counts[rule.name] = (counts[rule.name] ?? 0) + count;
    }
  }

  return {
    findings,
    counts,
    clean: findings.length === 0,
    summary() {
      // The class word comes from the rule's own plural, so two matches of
      // `ipv4 address` read as `2 ipv4 addresses`, not `2 ipv4 addresss`. This is
      // the line a person decides on before accepting an export.
      return findings.map((finding) => {
        const word = finding.count === 1 ? finding.rule : pluralByRule.get(finding.rule) ?? `${finding.rule}s`;
        return `${finding.path}: ${finding.count} ${word}`;
      });
    },
  };
}

/**
 * Scan one value the export carries, under the same report contract as
 * `scrubFields`: class and count, never the match.
 */
export function scrubValue(path: string, text: string, host: ScrubHost): ScrubReport {
  return scrubFields([{ path, text }], host);
}

/** The acceptance an owner gives for one finding: its field, its class, its exact text. */
export function acceptFinding(finding: ScrubFinding): ScrubAcceptance {
  return { path: finding.path, rule: finding.rule, digest: finding.digest };
}

/**
 * What still blocks the export once the owner's acceptances are taken into
 * account. The export runs only when this is empty: every match removed, or
 * explicitly accepted as "this class on this field, in this text, is not private"
 * (D17: the save opens with zero unresolved matches). An acceptance whose digest no
 * longer matches the field is stale and resolves nothing.
 */
export function unresolved(report: ScrubReport, accepted: readonly ScrubAcceptance[] = []): ScrubFinding[] {
  return report.findings.filter(
    (finding) =>
      !accepted.some((each) => each.path === finding.path && each.rule === finding.rule && each.digest === finding.digest),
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
 * remembering to list it (amendment 59; brief 140-146 says what must be caught, not
 * what may be skipped). Values are scanned as the author wrote them; nothing here
 * trims (amendment 58).
 */
export function scrubFieldsOf(team: unknown): ScrubField[] {
  const fields: ScrubField[] = [];
  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      if (path !== "") fields.push({ path, text: node });
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((each, index) => walk(each, path === "" ? String(index) : `${path}.${index}`));
      return;
    }
    if (node !== null && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) walk(value, path === "" ? key : `${path}.${key}`);
    }
  };
  walk(team, "");
  return fields;
}
