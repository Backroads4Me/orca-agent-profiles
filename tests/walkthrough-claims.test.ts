// The one forbidden-word list, applied to the two absence findings the owner's walkthrough
// reported: `agent missing` on the member and lead badges, and `there is no readable file at X`
// for a file the plugin reached and could not read.
//
// Both are the same class of sentence as the ones `CLAIMS.absence` already held: a surface stating
// that something is not there, or handing down a verdict about a file, when nothing established
// it. `hidden.team.json` at mode `000` yields `EACCES` and the card answers that there is no
// readable file at it; a slot the file leaves blank yields a badge that calls the agent missing.
// Neither is an absence the plugin looked for, so neither may be said, and the reason to hold the
// words in the one list rather than in spot checks is that the next surface writes its own
// sentence and nobody re-reads the last one.
//
// Three things are pinned here.
//
//   - the list owns the wording, so a check against the list catches it in any casing;
//   - a row that forbids absence cannot say it, which is proved by removing the allowance rather
//     than by trusting one, because an allowance suspends its phrase for every surface;
//   - an allowance is a deadline and not an exception: it names one file, that file has to still
//     spell the phrase, no other file under `src/` may spell it, and it carries a reason and the
//     change that retires it. This is the shape `tests/team-editor.test.ts` already uses for who
//     may spell a schema default, where an exemption nobody needs is a hole with paperwork.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

// `./state-table.ts` is the module that holds `CLAIMS`, and it answers for the worker, so importing
// it puts this file in reach of the CLI layer, which can spawn a program. Loading the fixtures is
// what arms the live-host tripwires for this process, the same way `dev/fake-cli.ts` arms them.
import "../dev/fixtures.ts";

import {
  CLAIMS,
  CLAIM_EXEMPTIONS,
  assertNoForbiddenClaims,
  forbiddenPhraseHits,
  forbiddenVocabulary,
  stateRow,
  type StateRow,
} from "./state-table.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** The wording the owner's two findings turned on, as `CLAIMS.absence` must spell it. */
const ABSENCE_FINDINGS = [
  "agent missing",
  "model missing",
  "effort missing",
  "there is no readable file at",
] as const;

/** Every phrase the list forbids, of every class, lowercased. */
function everyListedPhrase(): Set<string> {
  return new Set(
    (Object.keys(CLAIMS) as (keyof typeof CLAIMS)[]).flatMap((kind) =>
      CLAIMS[kind].phrases.map((phrase) => phrase.toLowerCase()),
    ),
  );
}

/**
 * The quoted strings a source file spells, with the line each sits on, as the TypeScript parser
 * reads them.
 *
 * Comments are left out on purpose: `src/shared/schema.ts` explains a save rule with the words "an
 * agent missing here" in a comment, and a guard that failed on prose would be a guard people work
 * around. Templates count, because the `unreadable` sentence is one.
 */
function spelledStrings(path: string, source: string): { value: string; line: number }[] {
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.ES2022,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: { value: string; line: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      found.push({ value: node.text, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Every `src/` source file, repo-relative, in a stable order. */
function srcFiles(dir = "src"): string[] {
  return readdirSync(join(repoRoot, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return srcFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

/** The lines of `file` that spell `phrase`, matched the way the list matches it: on case alone. */
function spellingsOf(file: string, phrase: string): { value: string; line: number }[] {
  const needle = phrase.toLowerCase();
  return spelledStrings(file, readFileSync(join(repoRoot, file), "utf8")).filter((each) =>
    each.value.toLowerCase().includes(needle),
  );
}

/** Whether one allowance covers this file's spelling of this phrase. */
function coveredBy(file: string, phrase: string): boolean {
  return CLAIM_EXEMPTIONS.some(
    (each) => each.file === file && each.phrase.toLowerCase() === phrase.toLowerCase(),
  );
}

/** The phrases a `wording` allowance lifts out of every surface's check, lowercased. */
function wordingScopedPhrases(): Set<string> {
  return new Set(
    CLAIM_EXEMPTIONS.filter((each) => each.scope === "wording").map((each) => each.phrase.toLowerCase()),
  );
}

/** Whether a `wording` allowance covers what this piece of text says. */
function liftedByWordingAllowance(text: string): boolean {
  const spoken = text.toLowerCase();
  return [...wordingScopedPhrases()].some((phrase) => spoken.includes(phrase));
}

/** A row that forbids absence and establishes nothing about anybody's disk. */
const UNREADABLE_ROW = stateRow("S3-unreadable-named");

test("the one list owns the two absence findings", () => {
  const listed = everyListedPhrase();
  for (const phrase of ABSENCE_FINDINGS) {
    assert.ok(
      CLAIMS.absence.phrases.some((each) => each.toLowerCase() === phrase),
      `CLAIMS.absence does not spell "${phrase}", so no surface is held to it`,
    );
    // Held once, in the class the claim belongs to, rather than copied into a second class where
    // a second list could drift from the first.
    const elsewhere = (Object.keys(CLAIMS) as (keyof typeof CLAIMS)[])
      .filter((kind) => kind !== "absence")
      .filter((kind) => CLAIMS[kind].phrases.some((each) => each.toLowerCase() === phrase));
    assert.deepEqual(elsewhere, [], `"${phrase}" is forbidden by absence and by ${elsewhere.join(", ")}`);
    assert.ok(listed.has(phrase), `${phrase} is not in the list at all`);
  }
});

test("the list catches the two findings in every casing, not in one writer's punctuation", () => {
  const phrases = CLAIMS.absence.phrases;
  const casings: [string, (each: string) => string][] = [
    ["as the list spells it", (each) => each],
    ["all lower", (each) => each.toLowerCase()],
    ["sentence case", (each) => each.charAt(0).toUpperCase() + each.slice(1)],
    ["all upper", (each) => each.toUpperCase()],
  ];
  for (const phrase of ABSENCE_FINDINGS) {
    for (const [name, cast] of casings) {
      const said = cast(phrase);
      assert.deepEqual(
        forbiddenPhraseHits(`The team file could not be read: ${said} /tmp/aps-check/locked/hidden.team.json`, phrases),
        [phrase],
        `the list misses "${said}" (${name}), so a surface could say it in that casing`,
      );
    }
  }
  // The two findings are sentences inside longer ones, which is how a card and a badge reach them.
  assert.deepEqual(
    forbiddenPhraseHits("Engineer | agent missing | whenToUse empty", phrases),
    ["agent missing"],
    "a badge in the middle of a roster line is still the badge's claim",
  );
});

test("a row that forbids absence is refused for saying either finding", () => {
  assert.ok(UNREADABLE_ROW.forbidden.includes("absence"), "the row this test speaks through has to forbid absence");
  const said: [string, string][] = [
    ["the member badge", "Engineer: agent missing"],
    ["the lead badge", "Lead: agent missing"],
    ["the model badge", "Engineer: model missing"],
    ["the effort badge", "Engineer: effort missing"],
    ["the unreadable card", "there is no readable file at /tmp/aps-check/locked/hidden.team.json"],
  ];
  // A `spelling` allowance forgives a file's source and nothing else, so a screen that draws one of
  // the badge words is refused by the row's own vocabulary today, before the slice that owns the
  // wording lands. The `wording` allowance is the wider concession, and the next test is what
  // proves it, and only it, is what stands between that sentence and this failure.
  for (const [surface, text] of said) {
    const lifted = liftedByWordingAllowance(text);
    if (lifted) {
      assert.deepEqual(
        forbiddenPhraseHits(text, forbiddenVocabulary(UNREADABLE_ROW).phrases),
        [],
        `${surface} is under a wording allowance and is still being checked against it`,
      );
      assert.notDeepEqual(
        forbiddenPhraseHits(text, CLAIMS.absence.phrases),
        [],
        `${surface} says "${text}" and the list itself does not forbid it`,
      );
      continue;
    }
    assert.throws(
      () => assertNoForbiddenClaims(UNREADABLE_ROW, surface, [text]),
      /does not establish/,
      `${surface} says "${text}" over a row that forbids absence and the guard lets it through`,
    );
  }
  // The wiring is proved end to end on a phrase no allowance covers at all, so this file is not
  // checking a matcher nobody calls.
  assert.throws(
    () => assertNoForbiddenClaims(UNREADABLE_ROW, "a surface inventing an absence", ["No team file was found here"]),
    /does not establish/,
    "a row that forbids absence is not held to the list it names",
  );
});

test("an allowance is what stands between the guard and the wording it forgives", () => {
  // A row's vocabulary is what the panel and the worker suites check their sentences against, so an
  // allowance is worth its paperwork only if taking it away puts the phrase back. Each `wording`
  // allowance has to be load-bearing on the very call the suites make, and each `spelling`
  // allowance has to leave its phrase in place, forgone in one file's source and still caught on
  // every screen. An allowance that changed nothing either way would be a note beside a guard that
  // was never going to bite.
  assert.ok(UNREADABLE_ROW.forbidden.includes("absence"), "the row this test speaks through has to forbid absence");
  const unguarded = rowPhrases(UNREADABLE_ROW);
  const guarded = forbiddenVocabulary(UNREADABLE_ROW).phrases;
  const held = (list: string[], phrase: string) =>
    list.some((each) => each.toLowerCase() === phrase.toLowerCase());
  for (const each of CLAIM_EXEMPTIONS) {
    assert.ok(held(unguarded, each.phrase), `"${each.phrase}" is not in the list, so its allowance forgives nothing`);
    if (each.scope === "wording") {
      assert.ok(
        !held(guarded, each.phrase),
        `"${each.phrase}" is under a wording allowance and still reaches a row's vocabulary, so no surface is caught saying it`,
      );
      continue;
    }
    assert.ok(
      held(guarded, each.phrase),
      `"${each.phrase}" is under a spelling allowance only, so a screen drawing it must still be refused`,
    );
  }
  assert.ok(
    CLAIM_EXEMPTIONS.some((each) => each.scope === "spelling") && CLAIM_EXEMPTIONS.some((each) => each.scope === "wording"),
    "both allowance scopes have to be in use, or the narrower one is untested",
  );
  // The filter is narrow: a forbidden sentence nobody was forgiven for is still there to be caught.
  assert.ok(
    guarded.some((phrase) => phrase.toLowerCase() === "no team file"),
    "a forbidden sentence with no allowance is missing from the row's vocabulary, so the allowance is not a switch",
  );
});

/** Every sentence the row's own classes forbid, with the allowances read back in. */
function rowPhrases(row: StateRow): string[] {
  return (Object.keys(CLAIMS) as (keyof typeof CLAIMS)[]).flatMap((kind) =>
    row.forbidden.includes(kind) ? [...CLAIMS[kind].phrases] : [],
  );
}

test("every allowance names a file that still spells the phrase it forgives", () => {
  for (const each of CLAIM_EXEMPTIONS) {
    assert.ok(existsSync(join(repoRoot, each.file)), `${each.file} does not exist, so its allowance is unearned`);
    const found = spellingsOf(each.file, each.phrase);
    assert.ok(
      found.length > 0,
      `${each.file} no longer spells "${each.phrase}"; drop the allowance so the guard catches the claim again`,
    );
    assert.ok(each.because.trim().length > 30, `${each.file}: an allowance has to say why it is not the claim`);
    assert.ok(each.retiresWhen.trim().length > 20, `${each.file}: an allowance has to name what retires it`);
    assert.ok(
      everyListedPhrase().has(each.phrase.toLowerCase()),
      `${each.file} is forgiven for "${each.phrase}", which the list does not forbid`,
    );
    const twins = CLAIM_EXEMPTIONS.filter(
      (other) => other.file === each.file && other.phrase.toLowerCase() === each.phrase.toLowerCase(),
    );
    assert.equal(twins.length, 1, `${each.file} is listed twice for "${each.phrase}"`);
  }
});

test("no file under src spells an exempted absence outside its allowance", () => {
  // The test that makes the guard worth having: a new surface writing its own copy of either
  // finding fails here, in whichever file it appears, rather than joining the forgiven set.
  const offenders: string[] = [];
  for (const file of srcFiles()) {
    for (const phrase of ABSENCE_FINDINGS) {
      for (const each of spellingsOf(file, phrase)) {
        if (!coveredBy(file, phrase)) {
          offenders.push(`${file}:${String(each.line)} spells "${phrase}" with no allowance: ${each.value}`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], "an absence the list forbids is spelled by a file no allowance names");
});

test("the scan reads what the files spell and not what their comments say", () => {
  // `src/shared/schema.ts` explains a save rule with the words "an agent missing here" in a
  // comment. If the scan reached comments, that sentence would have to be excused too, and a guard
  // that reads prose is a guard that gets widened until it means nothing.
  const comment = spelledStrings("src/shared/schema.ts", readFileSync(join(repoRoot, "src/shared/schema.ts"), "utf8"));
  assert.ok(
    !comment.some((each) => each.value.toLowerCase().includes("agent missing")),
    "a comment is being read as a surface's wording, so the scan is not the guard it claims to be",
  );
  // And the other half: the exempted spellings really are seen, so the scan is not silently empty.
  for (const each of CLAIM_EXEMPTIONS) {
    assert.ok(
      spellingsOf(each.file, each.phrase).length > 0,
      `the scan does not see ${each.file}'s "${each.phrase}", so it would miss a new spelling too`,
    );
  }
});
