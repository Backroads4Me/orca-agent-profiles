// The decision record must point at decisions that exist.
//
// An entry cites another by number, and a reader who follows a citation that was never written finds
// nothing and has no way to tell whether the rule is missing or the number is wrong. D54 did exactly
// that, citing a D53 that lives only on the S8 branch, so the citation is now checked rather than
// trusted. A number that is not this file's has to say, in its own sentence, which branch it lives on
// and that it lands with that slice.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("every decision an entry cites is a decision this file makes", () => {
  const record = readFileSync(`${repoRoot}/docs/decisions.md`, "utf8");
  const defined = new Set([...record.matchAll(/^\*\*D(\d+) - /gm)].map((match) => match[1]));
  assert.ok(defined.size > 40, `the record should hold the decisions it has accrued, found ${defined.size}`);

  const dangling: string[] = [];
  for (const match of record.matchAll(/\bD(\d+)\b/g)) {
    const id = match[1];
    if (id === undefined || defined.has(id)) continue;
    const start = Math.max(record.lastIndexOf(". ", match.index), record.lastIndexOf("\n", match.index)) + 2;
    const next = record.indexOf(". ", match.index);
    const sentence = record.slice(start, next < 0 ? record.length : next + 2).replace(/\s+/g, " ").trim();
    // A rule that genuinely lives on a branch that has not merged yet may be named, as long as the
    // sentence says where it is and that it arrives with that slice.
    if (/branch\b/.test(sentence) && /\blands with\b|will become\b/.test(sentence)) continue;
    dangling.push(`${match[0]}: ${sentence}`);
  }
  assert.deepEqual(dangling, [], "a citation a reader cannot follow is a rule this record does not make");
});
