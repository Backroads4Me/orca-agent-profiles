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
import { join } from "node:path";
import ts from "typescript";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/**
 * A string constant read out of the module that exports it, with the parser rather than an import. This
 * file checks prose against source text, and an import would run the module's whole graph - zod, the
 * Node halves, the CLI layer - inside a test that wants one sentence, which a standing guard in
 * `tests/cli.test.ts` rightly refuses. A value that has stopped being a plain literal is refused here
 * too, rather than quietly compared against something else.
 */
function exportedString(name: string): string {
  const path = join(repoRoot, "src/worker/main.ts");
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) continue;
      assert.ok(
        declaration.initializer !== undefined && ts.isStringLiteral(declaration.initializer),
        `src/worker/main.ts exports ${name} as something other than a plain string literal, so the record has nothing fixed to be compared with`,
      );
      return (declaration.initializer as ts.StringLiteral).text;
    }
  }
  return assert.fail(`src/worker/main.ts exports no ${name}`);
}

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

test("what the record says the item's command does is what the command does", () => {
  const record = readFileSync(`${repoRoot}/docs/decisions.md`, "utf8");
  // One entry, from its heading to the next entry or the next section, with the record's line wrapping
  // folded away so a sentence split over three lines is still one sentence to compare.
  const entry = (id: number): string => {
    const start = record.indexOf(`**D${id} - `);
    assert.notEqual(start, -1, `the record holds no D${id}, so nothing here can check what it claims about the item`);
    const rest = record.slice(start);
    const stop = rest.search(/\n(?=\*\*D\d+ - |## )/);
    return (stop < 0 ? rest : rest.slice(0, stop)).replace(/\s+/g, " ");
  };
  const entries: readonly [string, string][] = [
    ["D27", entry(27)],
    ["D56", entry(56)],
  ];
  // The command's sentence is read out of the module that exports it rather than imported: this file
  // compares prose with source text, and importing the worker would drag its whole module graph - zod,
  // the CLI layer, the Node halves - into a test that wants one string. The record quotes it, so
  // rewriting either side and leaving the other behind fails here rather than in a review, which is how
  // a paragraph about behaviour stays a description of the code rather than a story about it.
  const [, d27] = entries[0]!;
  const quoted = /"([^"]+)"/.exec(d27)?.[1];
  assert.equal(
    quoted,
    exportedString("OPEN_TEAM_SENTENCE"),
    `the record's sentence for the item's command is not the sentence the worker answers with: the record says ${JSON.stringify(quoted)} and src/worker/main.ts exports ${JSON.stringify(exportedString("OPEN_TEAM_SENTENCE"))}`,
  );
  for (const [name, text] of entries) {
    assert.match(
      text,
      /OPEN_TEAM_SENTENCE/,
      `${name} has stopped naming the constant the command answers with, so its account of the command can no longer be checked against the code`,
    );
    // Both readings below are behaviour the suite forbids: `tests/worker.test.ts` requires the command to
    // make no opening call and to carry no count and no state clause, so a record that says either is a
    // record that sends the next reader into a red test.
    assert.doesNotMatch(
      text,
      /opens the current team file|repeats [^.;]*in brackets|naming the panel and the problem count/,
      `${name} describes the item's command opening a file, repeating a count, or repeating the row's clause in brackets - none of which the command does, and the suite forbids all three`,
    );
  }

  // The row type's own doc comment is what the next author of the table reads, so it is held to the same
  // two things as the record: it names the constant the command answers with, and it does not claim the
  // command repeats a clause or opens a file. A rule that lives only in a comment is a rule somebody
  // improves away, and this one was: the comment carried the old behaviour after the code left it.
  const tableSource = readFileSync(join(repoRoot, "tests/state-table.ts"), "utf8");
  const barAt = tableSource.indexOf("bar?: { text: string");
  assert.notEqual(barAt, -1, "StateRow's bar field has been renamed or removed, so the comment that teaches its rules hangs over nothing");
  const opened = tableSource.lastIndexOf("/**", barAt);
  const closed = tableSource.lastIndexOf("*/", barAt);
  assert.ok(opened !== -1 && closed > opened, "no doc comment sits above StateRow's bar, so the rules it taught have gone unwritten");
  const barDoc = tableSource.slice(opened + 3, closed).replace(/\s+/g, " ");
  assert.match(
    barDoc,
    /OPEN_TEAM_SENTENCE/,
    "the comment above StateRow's bar no longer names the constant the item's command answers with, so whoever edits a row's `says` next has nothing to check it against",
  );
  assert.doesNotMatch(
    barDoc,
    /in brackets|opens the current team file/,
    "the comment above StateRow's bar says the item's command repeats the row's clause in brackets or opens a file, and it does neither",
  );
});
