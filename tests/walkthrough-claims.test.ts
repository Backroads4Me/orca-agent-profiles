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
  BAR_ONLY,
  CLAIMS,
  CLAIM_AUTHORITIES,
  CLAIM_EXEMPTIONS,
  assertNoForbiddenClaims,
  forbiddenPhraseHits,
  forbiddenVocabulary,
  STATE_ROWS,
  stateRow,
  wordingAllowanceFaults,
  type ClaimClass,
  type ClaimExemption,
  type StateRow,
} from "./state-table.ts";

// The frame's approved sentences, owned by the editor's suite, which holds them equal to what the
// mounted page draws. This file supplies the vocabulary and reads the violations back, so neither side
// of the comparison is read from the other.
import { FRAME_SENTENCES, frameClaimViolations, sentenceRenderings } from "../src/editor/frame-sentences.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** The wording the owner's findings turned on, and the claim class each one belongs to. */
const FINDINGS: readonly { phrase: string; kind: ClaimClass }[] = [
  { phrase: "agent missing", kind: "absence" },
  { phrase: "model missing", kind: "absence" },
  { phrase: "effort missing", kind: "absence" },
  { phrase: "there is no readable file at", kind: "absence" },
  { phrase: "Team OK", kind: "cleanliness" },
];

/** The findings the absence class owns, which is where two of the owner's findings landed. */
const ABSENCE_FINDINGS = FINDINGS.filter((each) => each.kind === "absence").map((each) => each.phrase);

/** Every phrase the list forbids, of every class, lowercased. */
function everyListedPhrase(): Set<string> {
  return new Set(
    (Object.keys(CLAIMS) as (keyof typeof CLAIMS)[]).flatMap((kind) =>
      CLAIMS[kind].phrases.map((phrase) => phrase.toLowerCase()),
    ),
  );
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

/**
 * The wording one node spells on its own, when the whole of it is known from the source: a string,
 * a template with no substitutions, or a template whose every substitution is itself a literal.
 */
function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let folded = node.head.text;
    for (const span of node.templateSpans) {
      const inner = literalText(span.expression);
      if (inner === undefined) return undefined;
      folded += inner + span.literal.text;
    }
    return folded;
  }
  if (ts.isParenthesizedExpression(node)) return literalText(node.expression);
  return undefined;
}

/** A `+` chain whose every operand is known from the source, folded to the one string it builds. */
function concatenatedText(node: ts.Node): string | undefined {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = concatenatedText(node.left);
    const right = concatenatedText(node.right);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  return literalText(node);
}

/**
 * The wording a source file spells, with the line each sits on, as the TypeScript parser reads them.
 *
 * Four shapes are read, because a surface reaches a sentence in all four: a string or a template,
 * the text a `.tsx` screen puts between tags, a template whose substitutions are literals, and a
 * `+` chain of any of those. The last three are how a phrase assembled out of pieces still says the
 * phrase, and a guard that read only whole literals would pass while the screen said it.
 *
 * Comments are left out on purpose: `src/shared/schema.ts` explains a save rule with the words "an
 * agent missing here" in a comment, and a guard that failed on prose would be a guard people work
 * around. A piece of text is still recorded on its own as well as folded, so a phrase that lives in
 * one half of a template is matched by the half that holds it.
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
  const at = (node: ts.Node): { line: number } => ({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      found.push({ value: node.text, ...at(node) });
    }
    if (ts.isJsxText(node) && node.text.trim() !== "") {
      found.push({ value: node.text, ...at(node) });
    }
    const folded = literalText(node) ?? concatenatedText(node);
    if (folded !== undefined && folded !== (ts.isStringLiteral(node) ? node.text : undefined)) {
      found.push({ value: folded, ...at(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}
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

test("the list catches each finding in every casing, not in one writer's punctuation", () => {
  const casings: [string, (each: string) => string][] = [
    ["as the list spells it", (each) => each],
    ["all lower", (each) => each.toLowerCase()],
    ["sentence case", (each) => each.charAt(0).toUpperCase() + each.slice(1)],
    ["all upper", (each) => each.toUpperCase()],
  ];
  for (const { phrase, kind } of FINDINGS) {
    const phrases = CLAIMS[kind].phrases;
    for (const [name, cast] of casings) {
      const said = cast(phrase);
      assert.deepEqual(
        forbiddenPhraseHits(`The team file could not be read: ${said} /tmp/aps-check/locked/hidden.team.json`, phrases),
        [phrase],
        `the list misses "${said}" (${name}), so a surface could say it in that casing`,
      );
    }
  }
  // The findings are sentences inside longer ones, which is how a card, a badge and a headline get
  // them out: the bare verdict is the first clause of the qualified one, and the badge sits in the
  // middle of a roster line.
  assert.deepEqual(
    forbiddenPhraseHits("Engineer | agent missing | whenToUse empty", CLAIMS.absence.phrases),
    ["agent missing"],
    "a badge in the middle of a roster line is still the badge's claim",
  );
  assert.deepEqual(
    forbiddenPhraseHits(
      "Team OK. 10 values were not checked on this host, so they are shown as unverified.",
      CLAIMS.cleanliness.phrases,
    ),
    ["Team OK"],
    "a qualifier after the verdict is a second sentence, and the verdict is still the headline",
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

test("an allowance is what stands between the guard and the wording it forgives", (t) => {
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
  if (!CLAIM_EXEMPTIONS.some((each) => each.scope === "spelling")) {
    // The narrower tier has no live entry now that the badge wording left src/panel/panel.tsx: no file
    // under src/ spells a forbidden phrase any more, so a file-scoped forgiveness has nothing legitimate
    // to forgive. An assertion that the real table uses the tier would push somebody to invent an entry,
    // which is the phantom allowance this table was already cleaned of once. The gap stays visible in the
    // run instead: either a file legitimately comes to spell a forbidden phrase and earns the tier, or the
    // tier is dead machinery and goes.
    t.skip("the spelling tier has no live entry, so the narrower scope is unexercised by the tree");
  }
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

/**
 * What to do when an allowance's file stops spelling its phrase. Both honest outcomes are named because a
 * reader standing at a red suite reaches for whatever makes it green, and deleting a phrase is the one move
 * this table forbids: a retired wording walks back in through the front door.
 */
function allowanceStaleMessage(file: string, phrase: string): string {
  return (
    `${file} no longer spells "${phrase}". Do not delete the phrase or the entry: either re-point the ` +
    `allowance at the file that now spells it, or re-author the authority as retiredBy with the decision ` +
    `and a quote from that decision's own body`
  );
}

/** What to do when a listed phrase has no authority, which is never to un-list the phrase. */
function authorityMissingMessage(phrase: string): string {
  return (
    `CLAIMS forbids ${JSON.stringify(phrase)} and no authority accounts for it. Do not delete the phrase: ` +
    `name what speaks it, name the row that screens it, or name the decision and the words of its own that retired it`
  );
}

/**
 * Why this allowance is not earned, or nothing when it is. The guard and the test below read the same
 * function, so what a reader sees at a failure is the string this suite holds to a standard.
 */
function staleAllowanceFault(each: { readonly file: string; readonly phrase: string }): string | undefined {
  if (!existsSync(join(repoRoot, each.file))) {
    return `${each.file} does not exist, so its allowance is unearned. ${allowanceStaleMessage(each.file, each.phrase)}`;
  }
  if (spellingsOf(each.file, each.phrase).length === 0) {
    return allowanceStaleMessage(each.file, each.phrase);
  }
  return undefined;
}

/**
 * A deletion verb standing as an instruction rather than inside a prohibition. "Do not delete the phrase"
 * is the rule; "delete the phrase" is the thing the rule forbids, and a plain keyword scan cannot tell the
 * two apart, which is what makes a check for banned words check nothing.
 */
function instructsDeletion(text: string): string | undefined {
  for (const match of text.matchAll(/\b(drop|delete|remove|un-list|unlist)\b/gi)) {
    const before = text.slice(0, match.index).toLowerCase();
    if (/(?:do not|don't|dont|never|cannot|can't|no)\s+$/.test(before)) continue;
    return match[0];
  }
  return undefined;
}

test("a failing allowance or authority tells the reader what to do, and never to delete", () => {
  // A rule that took a round to establish is worth nothing if the string its reader sees at the moment of
  // failure contradicts it, so the diagnostics are asserted rather than admired. The failure path is driven
  // through the function the guard itself calls, which is what makes this a check rather than a copy.
  // The earned side is read off the live table rather than named: a hardcoded (file, phrase) pair is a
  // snapshot of what the tree forgave when this test was written, and the tree moves. That is the same
  // stale-premise defect this build has been removing everywhere else, and it showed up here the day the
  // badge wording left src/panel/panel.tsx.
  const live = CLAIM_EXEMPTIONS[0];
  assert.ok(live, "this test reasons from a live allowance, and the table holds none to reason from");
  const earned = staleAllowanceFault({ file: live.file, phrase: live.phrase });
  assert.equal(earned, undefined, `a live allowance is being reported stale, so the failure path below proves nothing: ${earned}`);
  const reported = staleAllowanceFault({ file: "src/panel/the-badge-table-moved.ts", phrase: live.phrase });
  if (reported === undefined) assert.fail("an allowance whose file cannot spell its phrase is not reported stale at all");
  const moved = reported;
  assert.match(moved, /re-point/i, `the allowance failure does not name re-pointing the file: ${moved}`);
  assert.match(moved, /retiredBy/i, `the allowance failure does not name re-authoring as a retirement: ${moved}`);
  assert.match(moved, /quote/i, `the allowance failure does not require a quote from the decision: ${moved}`);
  assert.equal(instructsDeletion(moved), undefined, `the allowance failure tells the reader to ${instructsDeletion(moved) ?? "something"}: ${moved}`);
  const missing = authorityMissingMessage("Team OK");
  assert.match(missing, /retired/i, `the authority failure does not name retirement as an outcome: ${missing}`);
  assert.equal(instructsDeletion(missing), undefined, `the authority failure tells the reader to ${instructsDeletion(missing) ?? "something"}: ${missing}`);
  // The helper is what makes the two checks above mean anything, so it is tested against both readings of
  // the same verb: a prohibition, which is the rule, and an instruction, which is what the rule forbids.
  assert.equal(instructsDeletion("Do not delete the phrase or the entry"), undefined, "a prohibition is being read as an instruction, which would fail every honest message");
  assert.equal(instructsDeletion("; drop the allowance so the guard catches the claim again"), "drop", "an instruction to drop something goes uncaught, so the check above is a keyword scan");
  assert.equal(instructsDeletion("CLAIMS forbids it, or delete it"), "delete", "an instruction to delete goes uncaught, so the check above is a keyword scan");
});

test("every allowance names a file that still spells the phrase it forgives", () => {
  for (const each of CLAIM_EXEMPTIONS) {
    const stale = staleAllowanceFault(each);
    if (stale !== undefined) assert.fail(stale);
    const found = spellingsOf(each.file, each.phrase);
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
    // The allowance forgives these strings, not the file. A second spelling in a forgiven file is a
    // second claim, and a guard that read the file as forgiven would be a guard that stopped looking.
    const sorted = (values: string[]) => [...values].sort();
    assert.deepEqual(
      sorted(found.map((spelling) => spelling.value)),
      sorted([...each.forgives]),
      `${each.file} spells "${each.phrase}" as ${JSON.stringify(sorted(found.map((spelling) => spelling.value)))}, which is not the ${String(each.forgives.length)} string(s) its allowance forgives (${JSON.stringify(sorted([...each.forgives]))})`,
    );
    for (const forgiven of each.forgives) {
      assert.ok(
        forgiven.toLowerCase().includes(each.phrase.toLowerCase()),
        `${each.file}'s allowance forgives ${JSON.stringify(forgiven)}, which does not contain the phrase`,
      );
    }
  }
});

test("no file under src spells a listed finding outside its allowance", () => {
  // The test that makes the guard worth having: a new surface writing its own copy of any of the
  // findings fails here, in whichever file it appears, rather than joining the forgiven set.
  const offenders: string[] = [];
  for (const file of srcFiles()) {
    for (const { phrase } of FINDINGS) {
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

/** Every file under `src/` spelling each phrase the table forgives, keyed by the lowercased phrase. */
function spellersByPhrase(): Map<string, string[]> {
  const files = srcFiles();
  const map = new Map<string, string[]>();
  for (const each of CLAIM_EXEMPTIONS) {
    const key = each.phrase.toLowerCase();
    if (!map.has(key)) map.set(key, files.filter((file) => spellingsOf(file, each.phrase).length > 0));
  }
  return map;
}

/**
 * What one row declares its own surfaces will say: the bar it expects, the sentences it permits, and
 * the answer it hands the screens. A row's `note` is left out because it is prose about the row, and
 * a sentence about a claim is not a surface making one.
 */
function rowDeclaredText(row: StateRow): string {
  return JSON.stringify({ bar: row.bar, allowed: row.allowed, mock: row.mock, write: row.write }).toLowerCase();
}

/** Whether the table, as given, holds together. Empty means every `wording` allowance is earned. */
function allowanceFaults(exemptions: readonly ClaimExemption[], spellers?: Map<string, string[]>): string[] {
  return wordingAllowanceFaults(exemptions, {
    spellers: spellers ?? spellersByPhrase(),
    spokenByRows: STATE_ROWS.map(rowDeclaredText),
  });
}

test("every wording allowance is earned by a row that speaks it", () => {
  assert.ok(
    CLAIM_EXEMPTIONS.some((each) => each.scope === "wording"),
    "no wording allowance is in use, so the validator below would be checking an empty table",
  );
  assert.deepEqual(allowanceFaults(CLAIM_EXEMPTIONS), [], "a wording allowance is forgiving a sentence no checked row says");
});

test("widening an allowance to wording is caught, not rewarded", (t) => {
  // The attack the reviewer ran: two words in the table, no new entry, and the phrase leaves every
  // surface's vocabulary. Each spelling allowance is widened in turn - all entries naming its phrase
  // at once, which is how the attack lifts the phrase rather than one file's excuse - and the table
  // has to refuse. An edit to the table cannot satisfy the third condition on its own: a widened
  // entry earns nothing until a checked row is already speaking the phrase.
  const phrases = [...new Set(CLAIM_EXEMPTIONS.filter((each) => each.scope === "spelling").map((each) => each.phrase.toLowerCase()))];
  if (phrases.length === 0) {
    // Nothing stands at the narrower tier, so there is no entry here to widen and the attack has no
    // subject. Synthesising one would mean writing a file-scoped allowance for a phrase no file spells,
    // which is the phantom this table has been cleaned of once; the run reports the gap instead.
    t.skip("no allowance stands at the spelling tier, so widening one cannot be attempted");
    return;
  }
  assert.ok(phrases.length >= 1, "an attack with no phrase to widen proves nothing");
  for (const key of phrases) {
    const widened = CLAIM_EXEMPTIONS.map((each) =>
      each.phrase.toLowerCase() === key ? { ...each, scope: "wording" as const } : each,
    );
    assert.notDeepEqual(
      allowanceFaults(widened),
      [],
      `"${key}" left every surface's vocabulary because the table said so, with no row speaking it and no second file spelling it`,
    );
  }
});

test("each condition on a wording allowance bites on its own", () => {
  const loader = CLAIM_EXEMPTIONS.find((each) => each.scope === "wording");
  assert.ok(loader, "the loader's sentence has to be the standing wording allowance this test reasons from");
  const only = [loader];
  const soleSpeller = new Map<string, string[]>([[loader.phrase.toLowerCase(), [loader.file]]]);
  const spoken = [loader.phrase.toLowerCase()];

  // Earned: one entry, one file, one row saying it.
  assert.deepEqual(
    wordingAllowanceFaults(only, { spellers: soleSpeller, spokenByRows: spoken }),
    [],
    "a properly earned wording allowance is being refused, so the guard is a ban and not a check",
  );
  // Two entries naming one sentence is a convention across files, not one sentence in one place.
  const twin = { ...loader, file: "src/worker/main.ts" };
  assert.match(
    allowanceFaultText(wordingAllowanceFaults([...only, twin], { spellers: soleSpeller, spokenByRows: spoken })),
    /forgiven by 2 entries/,
    "a second allowance for one phrase let the phrase be lifted by editing the table",
  );
  // A file the tree does not name as the speller excuses nothing.
  assert.match(
    allowanceFaultText(wordingAllowanceFaults(only, { spellers: new Map(), spokenByRows: spoken })),
    /no file under src\/ still spells it/,
    "an allowance naming a file that no longer spells the phrase was accepted",
  );
  assert.match(
    allowanceFaultText(
      wordingAllowanceFaults(only, {
        spellers: new Map([[loader.phrase.toLowerCase(), [loader.file, "src/panel/panel.tsx"]]]),
        spokenByRows: spoken,
      }),
    ),
    /spell it/,
    "two files spelling one sentence let it be lifted from every surface",
  );
  // And the load-bearing one: nothing says it, so lifting it hides a claim nobody makes.
  assert.match(
    allowanceFaultText(wordingAllowanceFaults(only, { spellers: soleSpeller, spokenByRows: ["profiles: ok"] })),
    /no row's own text speaks it/,
    "a wording allowance for a sentence no row speaks was accepted",
  );
});

function allowanceFaultText(faults: string[]): string {
  return faults.join("\n");
}

test("the scan sees a phrase assembled out of pieces, not only one written whole", () => {
  // Three forms a screen can reach the same sentence by, each planted rather than trusted. Were the
  // scan narrowed to plain literals again, this is the test that says so instead of passing.
  const probes: [string, string, string][] = [
    ["JSX text", "probe.tsx", 'const card = <div className="badge">Engineer: agent missing</div>;\n'],
    ["a + chain", "probe.ts", 'const badge = "agent " + "missing";\n'],
    ["a template whose substitutions are literals", "probe.ts", "const badge = `agent ${\"missing\"}`;\n"],
    ["a chain of those", "probe.tsx", 'const badge = <b>{"agent " + "missing"}</b>;\n'],
  ];
  for (const [name, path, source] of probes) {
    const seen = spelledStrings(path, source).some((each) => each.value.toLowerCase().includes("agent missing"));
    assert.ok(seen, `the scan does not see "agent missing" spelled as ${name}`);
  }
});

test("what the scan cannot see is named, and the rendered screen is the guard for it", () => {
  // A phrase completed by a value the source does not hold - a variable, a join, a lookup - is
  // invisible to any static scan, so the scan is a tripwire and not the guard. The guard is the row's
  // own vocabulary applied to the text a surface actually rendered, which cannot be evaded that way.
  const evaded = "const word = \"missing\";\nconst badge = `agent ${word}`;\n";
  assert.ok(
    !spelledStrings("probe.ts", evaded).some((each) => each.value.toLowerCase().includes("agent missing")),
    "the scan is now catching what this test says it cannot, so widen the claim in the header too",
  );
  assert.throws(
    () => assertNoForbiddenClaims(UNREADABLE_ROW, "the rendered badge", ["Engineer: agent " + "missing"]),
    /does not establish/,
    "the rendered screen is not held to the phrase either, so nothing catches the assembled spelling",
  );
});

/**
 * Where a row's own approved wording breaks the vocabulary the row forbids.
 *
 * The suites compare a row's `bar.text` and `bar.says` against what the worker renders, so those two
 * strings are held to the worker's choices and never to the row's own claims, and a row's `allowed`
 * strings are compared against nothing at all. That leaves a row able to forbid a claim while its own
 * declared bar or its own approved screen carries it, which is the same defect arriving from the other
 * side: a check that passes because it stopped reading. It costs nothing today because no row's
 * approved wording breaks its own list.
 *
 * `approvedVocabularyFaults` is the same rule with the surface detached, and it is the call site the
 * frame's approved-prose set plugs into once that set is a module both suites import: an approved
 * sentence and a forbidden phrase must not meet, whichever surface the approved sentence belongs to.
 */
function approvedVocabularyFaults(
  approved: readonly (readonly [string, string])[],
  forbiddenPhrases: readonly string[],
  lifted: ReadonlySet<string>,
  source: string,
): string[] {
  const faults: string[] = [];
  for (const [field, value] of approved) {
    if (typeof value !== "string") continue;
    const spoken = value.toLowerCase();
    for (const phrase of forbiddenPhrases) {
      if (lifted.has(phrase)) continue;
      if (spoken.includes(phrase)) {
        faults.push(`${source} approves ${field} ${JSON.stringify(value)}, which contains the forbidden phrase ${JSON.stringify(phrase)}`);
      }
    }
  }
  return faults;
}

function rowVocabulary(row: StateRow): string[] {
  return row.forbidden.flatMap((kind) => CLAIMS[kind].phrases.map((phrase) => phrase.toLowerCase()));
}

function declaredWordingFaults(row: StateRow): string[] {
  const approved: [string, string][] = [
    ["bar.text", row.bar?.text ?? ""],
    ["bar.says", row.bar?.says ?? ""],
    ...(row.allowed ?? []).map((text, index): [string, string] => [`allowed[${String(index)}]`, text]),
  ];
  return approvedVocabularyFaults(approved, rowVocabulary(row), wordingScopedPhrases(), row.id);
}

const CLAIM_CLASSES = Object.keys(CLAIMS) as ClaimClass[];

test("a row's own approved wording satisfies the vocabulary the row itself forbids", () => {
  const faults = STATE_ROWS.flatMap(declaredWordingFaults);
  assert.deepEqual(faults, [], "a row is approving wording its own claim classes forbid, and no suite is reading it");
  // Each shape of approved wording is proved to bite on its own, so the condition cannot be narrowed
  // away field by field the way a single combined assertion could be.
  const cleanBar: StateRow = {
    id: "synthetic-clean-bar",
    state: "team",
    drive: "mock",
    note: "A row built to prove the rule can fail: it forbids cleanliness and declares the clean bar.",
    allowed: [],
    forbidden: ["cleanliness"],
    bar: { text: "Profiles: OK", tone: "success", says: "no problems" },
  };
  const barFaults = declaredWordingFaults(cleanBar);
  assert.ok(barFaults.length > 0, "the rule does not bite on a clean bar under a row that forbids cleanliness, so the hole is still open");
  for (const field of ["bar.text", "bar.says"]) {
    assert.ok(barFaults.some((fault) => fault.includes(field)), `the rule ignores a row's own ${field}, so that half of the hole stays open`);
  }
  const allowedFaults = declaredWordingFaults({
    ...cleanBar,
    bar: { text: "Profiles: 1 unverified", tone: "warning", says: "1 entry is for a host that could not be asked" },
    allowed: ["nothing the validator reported"],
  });
  assert.ok(
    allowedFaults.some((fault) => fault.includes("allowed[0]")),
    "the rule ignores a row's own allowed strings, so an approved screen can still carry a claim",
  );
});

/**
 * Where a vocabulary guard would reach for a corpus, and the module of that name is not one.
 *
 * `tests/prose-corpus.ts` is not the approved prose of any surface. It is the scrubber's adversarial
 * near-miss strings, the guidance text that seeds the P1 generator and the word list in
 * `tests/prose-language.ts`, written to sit as close to a secret class as ordinary English gets. Nothing
 * in it is approved or forbidden, so a cross-check between a forbidden vocabulary and that module comes
 * back clean and means nothing, which is exactly how a guard in this file would pass for the wrong
 * reason.
 *
 * The frame's approved sentences are `src/editor/frame-sentences.ts`, owned by the editor's suite, which
 * holds them equal to what the mounted page draws. This file hands that module its phrases and reads the
 * violations back; a clean call there is worth nothing unless the call below proves the cross-check can
 * fail, because the shape that starts passing for the wrong reason is the other side going quiet.
 */
test("the frame's approved sentences and this list's forbidden phrases never meet", () => {
  const phrases = CLAIM_CLASSES.flatMap((kind) => CLAIMS[kind].phrases);
  // A forbidden phrase the frame itself draws is not a contradiction between two owners: the frame approves
  // these words because its middle card renders them (`src/editor/team-editor.ts:296`), and this list bans
  // them where a screen would use them as a verdict over entries it did not check. The exemption is earned
  // from the approved set rather than from a table nobody checks, it is no wider than the collision it
  // answers - the same containment, in the same direction - and it cannot be granted by an entry the editor
  // marks `undrawn`, because an approved sentence nothing renders that another surface bans is exactly the
  // latent contradiction this check exists to report. `tests/team-editor.test.ts` holds that mark honest both
  // ways: a marked word something draws fails, and an unmarked word nothing draws fails too, so an unmarked
  // entry here is proved rendered rather than merely unclaimed.
  const drawn = FRAME_SENTENCES.filter((entry) => entry.undrawn === undefined)
    .flatMap((entry) => sentenceRenderings(entry.text))
    .map((said) => said.toLowerCase());
  const exempts = (phrase: string) => drawn.some((said) => said.includes(phrase.toLowerCase()));
  const unexempted = phrases.filter((phrase) => !exempts(phrase));
  const exempted = phrases.filter(exempts);
  // Containment proposes an exemption; the collision is what grants it. A phrase the frame never says
  // excuses nothing: `frameClaimViolations` has no rendering of it to report, so dropping it from the
  // compared list would be a label rather than an exemption, and it would keep its quiet cover the day a
  // rendering of it does arrive. So every exempted phrase has to be one the cross-check itself reports
  // when handed it alone, by a rendering of an entry the editor marks no `undrawn` reason. The second
  // reading is what stops the exemption being earned off a word no page draws, which is the same lie the
  // editor's own suite refuses from the other side.
  const unearned = exempted.filter((phrase) => frameClaimViolations([phrase]).length === 0);
  assert.deepEqual(
    unearned,
    [],
    `the cross-check exempts ${String(unearned.length)} phrase(s) no approved rendering says (${unearned.join(" | ")}), so the exemption is a label and not a collision the frame has to answer for`,
  );
  const drawnOnly = exempted.filter(
    (phrase) =>
      FRAME_SENTENCES.filter((entry) =>
        sentenceRenderings(entry.text).some((said) => said.toLowerCase().includes(phrase.toLowerCase())),
      ).every((entry) => entry.undrawn !== undefined),
  );
  assert.deepEqual(
    drawnOnly,
    [],
    `the cross-check exempts ${String(drawnOnly.length)} phrase(s) (${drawnOnly.join(" | ")}) only from entries the editor marks undrawn, which no page draws`,
  );
  // The ceiling is what keeps this an exemption rather than a quiet widening: the frame drawing more of the
  // banned vocabulary is a ruling to be made, not a fact to be discovered by an edit.
  assert.ok(
    exempted.length <= 2,
    `the frame draws ${String(exempted.length)} banned phrases (${exempted.join(" | ")}), which is wider than the one claim this exemption was earned for`,
  );
  assert.ok(phrases.length > 0, "the forbidden list is empty, so there is nothing for the cross-check to compare");
  assert.deepEqual(
    frameClaimViolations(unexempted),
    [],
    "an approved frame sentence carries a phrase this list forbids, so one of the two is wrong about the words the frame may use",
  );
  // The module reports an empty list as a violation rather than a pass, and this file depends on that:
  // a cross-check handed nothing compared nothing. Asserted rather than assumed, because the failure it
  // guards against is silent.
  assert.notDeepEqual(frameClaimViolations([]), [], "an empty forbidden list reads as a pass, so a quieting of this list would go unnoticed");
  // And the wiring itself is proved: a phrase lifted out of the approved set has to come back named,
  // which is the only thing that distinguishes a cross-check from a function that ignores its input.
  const probe = FRAME_SENTENCES.map((entry) => sentenceRenderings(entry.text)[0] ?? "")
    .find((said) => said.trim().length > 8 && !phrases.some((phrase) => said.toLowerCase().includes(phrase.toLowerCase())));
  assert.ok(probe !== undefined, "no approved sentence is free of the forbidden vocabulary, so the probe cannot be built");
  // Planted onto the vocabulary the clean call actually compared. Planting onto the full list would ask the
  // module to report the exempted phrase too, and the loop below would then read an accounted-for claim as
  // proof that the cross-check ignores its input.
  const planted = frameClaimViolations([...unexempted, probe as string]);
  assert.ok(
    planted.length > 0,
    `planting ${JSON.stringify(probe)}, a sentence the frame approves, produced no violation, so this cross-check is not reading the approved set`,
  );
  for (const violation of planted) {
    assert.ok(
      violation.includes(probe as string),
      `a violation was reported for something other than the planted phrase, so the clean call above is not the whole story: ${violation}`,
    );
  }
});

test("the row-side helper accepts clean prose and refuses a planted claim", () => {
  const forbidden = CLAIMS.cleanliness.phrases.map((phrase) => phrase.toLowerCase());
  assert.deepEqual(
    approvedVocabularyFaults(
      [["card", "The check ran and refused nothing; 1 entry is for a host that could not be asked."]],
      forbidden,
      wordingScopedPhrases(),
      "synthetic row",
    ),
    [],
    "the helper refuses approved prose that carries no claim, so it cannot be trusted to find one",
  );
  const planted = approvedVocabularyFaults(
    [["card", `The rules were run, and ${CLAIMS.cleanliness.phrases[0]}`]],
    forbidden,
    new Set<string>(),
    "synthetic row",
  );
  assert.ok(
    planted.length > 0,
    "the helper let an approved sentence carry a forbidden phrase, so the row-side cross-check would pass for the wrong reason",
  );
});

test("every forbidden phrase names what makes it a word that matters", () => {
  const listed = new Set<string>();
  for (const kind of CLAIM_CLASSES) {
    for (const phrase of CLAIMS[kind].phrases) listed.add(phrase.toLowerCase());
  }
  const keyed = Object.keys(CLAIM_AUTHORITIES);
  assert.equal(
    keyed.length,
    new Set(keyed.map((key) => key.toLowerCase())).size,
    "two authorities account for the same phrase in different spellings, so one of them is dead weight",
  );
  for (const phrase of listed) {
    assert.ok(
      keyed.some((key) => key.toLowerCase() === phrase),
      authorityMissingMessage(phrase),
    );
  }
  for (const [phrase, authority] of Object.entries(CLAIM_AUTHORITIES)) {
    const lower = phrase.toLowerCase();
    assert.ok(listed.has(lower), `an authority accounts for ${JSON.stringify(phrase)}, which the list does not forbid`);
    if ("spokenIn" in authority) {
      assert.ok(
        spellingsOf(authority.spokenIn, phrase).length > 0,
        `${JSON.stringify(phrase)} claims ${authority.spokenIn} spells it, and that file spells no such thing in any string a screen can draw: a ban is a legitimate authority, so say so instead`,
      );
    } else if ("screenedBy" in authority) {
      const row = STATE_ROWS.find((each) => each.id === authority.screenedBy);
      assert.ok(row !== undefined, `${JSON.stringify(phrase)} names row ${authority.screenedBy}, which the table does not have`);
      assert.ok(
        JSON.stringify(row).toLowerCase().includes(lower),
        `${JSON.stringify(phrase)} claims row ${authority.screenedBy} screens it, and that row does not speak it`,
      );
    } else if ("retiredBy" in authority) {
      const { decision, title, because } = authority.retiredBy;
      const decisions = readFileSync(join(repoRoot, "docs", "decisions.md"), "utf8");
      // Emphasis markers and line wrapping are layout, not wording, so both sides are read the same way
      // before comparing. Which decision the words came from is not layout, and that asymmetry is the
      // whole point: the check has to be able to tell one decision's body from another's.
      const key = (value: string) => value.replace(/\*\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
      const bodies: { id: string; body: string }[] = [];
      for (const heading of decisions.matchAll(/^\*\*(D\d+) - /gm)) {
        const start = (heading.index ?? 0) + heading[0].length;
        const next = decisions.indexOf("\n**D", heading.index ?? 0);
        bodies.push({ id: heading[1] as string, body: decisions.slice(start, next < 0 ? decisions.length : next) });
      }
      const entry = bodies.find((each) => each.id === decision);
      assert.ok(
        entry !== undefined,
        `${JSON.stringify(phrase)} is retired by ${decision}, which docs/decisions.md carries no heading for`,
      );
      assert.ok(
        key(entry.body).startsWith(key(title)),
        `${JSON.stringify(phrase)} cites ${decision} as "${title}", which is not the heading that decision carries`,
      );
      // A quote has to be able to carry a rule, so it is held to a clause rather than a noun phrase:
      // eight words, and one permission, obligation or prohibition among them. Both thresholds are
      // written here so the number can be argued with instead of rediscovered by the next author.
      const words = because.trim().split(/\s+/);
      assert.ok(
        words.length >= 8,
        `${JSON.stringify(phrase)} quotes ${decision} in ${String(words.length)} words; a quote has to carry a clause and the floor is eight, because "a team file" would be found almost anywhere and proves nothing about the rule cited`,
      );
      const spoken = key(because);
      const ruleWords = ["may", "must", "never", "not", "no", "only", "refuse", "forbid", "allow", "permit", "require", "shall", "cannot", "neither", "nor"];
      assert.ok(
        ruleWords.some((word) => new RegExp(`(^|[^a-z])${word}(?:s|d|ed|n)?([^a-z]|$)`).test(spoken)),
        `${JSON.stringify(phrase)} quotes ${decision} with no permission, obligation or prohibition in it, so the quote is a description rather than the rule being relied on: ${JSON.stringify(because)}`,
      );
      assert.ok(
        key(entry.body).includes(spoken),
        `${JSON.stringify(phrase)} quotes ${decision} as saying ${JSON.stringify(because)}, and that decision's own body does not say it`,
      );
      // What the checks here supply, and what nothing else in the build does. The repository-wide
      // citation sweep proves a cited number *exists*; it cannot tell whether the citation points at the
      // right decision, so a citation naming a real-but-wrong number passes it clean. That is exactly what
      // a prose line does after a decision is renumbered and its number is left behind: the number it still
      // names belongs to somebody else's real decision by then. Rightness lives here, in the quoted words
      // and in their being unique to that decision - and only for these fields. A citation in prose is
      // checked by no test at all, so re-authoring prose rather than renumbering it is the only net there.
      // And the words have to belong to the decision named. A quote that also sits inside a different
      // decision's body identifies nothing, so the citation would pass while pointing nowhere in
      // particular - the failure mode a long decision file grows into as authors paraphrase each other.
      const alsoSpokenBy = bodies.filter((each) => each.id !== decision && key(each.body).includes(spoken)).map((each) => each.id);
      assert.equal(
        alsoSpokenBy.length,
        0,
        `${JSON.stringify(phrase)} quotes ${decision} as saying ${JSON.stringify(because)}, but ${alsoSpokenBy.join(" and ")} ${alsoSpokenBy.length === 1 ? "says" : "say"} the same words, so the citation does not identify one decision`,
      );
      // Which sentence of the decision is the whole question, and nothing above this answers it. A
      // quote that occurs in the right body, belongs to no other decision, carries eight words and
      // names a rule is still accepted when it is that decision's *other* sentence: the retirement
      // of a different phrase, or the decision's own account of how it is tested. A citation whose
      // number is right and whose sentence is wrong is what this branch exists to refuse, so the
      // words are tied to the phrase three ways.
      //
      //   - one sentence: the quote has to lie inside a single sentence of the body, read from the
      //     body's own segmentation. A quote taken across a full stop glues two clauses into a
      //     statement neither makes alone, and the segmentation has to come from the body because a
      //     sentence starts with an ordinary word, which a test for "full stop, space, something
      //     that is not a letter" never sees once the quote is folded the way the comparison folds.
      //   - it names what it refuses: a word of the phrase has to appear in the quote as a word the
      //     sentence speaks. The surface this reads excludes data a decision quotes - paths, file
      //     names, kebab and snake tokens, camelCase, tokens carrying a digit - because the slash
      //     and the hyphen in `tests/team-target.test.ts` manufacture the very word edges that make
      //     `team` look like a word the sentence used, and a path is data about a test file, not a
      //     claim about a team file. `resolved` inside `unresolved` is the same accident one level
      //     down. A backticked span stays when it holds an ordinary word: this register mentions the
      //     word a ruling is about, and a ruling that refuses `missing` writes `missing`.
      //   - one quote per pair: two phrases never carry the same words, because where one sentence
      //     refuses two claims each entry owes the words that carry its own.
      const sentences = key(entry.body).split(/(?<=[.!?])\s+/);
      assert.ok(
        sentences.some((sentence) => sentence.includes(spoken)),
        `${JSON.stringify(phrase)} quotes ${decision} across a sentence boundary, which stitches two clauses into a quote neither of them says: ${JSON.stringify(because)}`,
      );
      const SUBJECT_STOPS = new Set([
        "that", "this", "with", "from", "have", "been", "were", "which", "their", "about", "would",
        "could", "should", "because", "before", "after", "them", "they", "there", "here", "what",
        "when", "where", "into", "over", "under", "than", "then", "only", "also", "such", "very",
        "most", "while", "whose", "whom", "will", "must", "may", "might", "shall", "does", "did",
        "done", "each", "other", "same", "onto", "upon", "nothing", "everything", "being", "both",
      ]);
      const refusedWords = phrase
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter((word) => word.length >= 4 && !SUBJECT_STOPS.has(word));
      assert.ok(
        refusedWords.length > 0,
        `${JSON.stringify(phrase)} carries no word a quote could point at, so no decision can be named as the thing that retired it`,
      );
      const isQuotedData = (token: string) =>
        token.includes("/") ||
        token.includes("_") ||
        token.includes("-") ||
        /\.[a-z]{1,5}$/.test(token) ||
        /\d/.test(token) ||
        /[a-z][A-Z]/.test(token);
      // What the word rule is allowed to read: the language of the sentence, with the data it
      // quotes taken out. A backticked span is removed when its content is data-shaped and kept
      // when it is an ordinary word, which is how the register mentions what a ruling refuses.
      const spokenWords = (quote: string) =>
        quote
          .replace(/`([^`]*)`/g, (span, inner: string) =>
            inner.trim().split(/\s+/).some(isQuotedData) ? " " : span)
          .split(/\s+/)
          .filter((token) => !isQuotedData(token))
          .join(" ");
      assert.ok(
        refusedWords.some((word) => new RegExp(`(^|[^a-z0-9])${word}(?:'s|es|ed|s|ing|d)?([^a-z0-9]|$)`).test(key(spokenWords(because)))),
        `${JSON.stringify(phrase)} quotes ${decision} as ${JSON.stringify(because)}, which says none of the words that make this phrase the claim it is (${refusedWords.join(", ")}), as words the sentence speaks rather than as letters inside a path, an identifier or a longer word; the right decision with the wrong sentence is still the wrong citation`,
      );
      const sameWords = Object.entries(CLAIM_AUTHORITIES)
        .filter(
          ([other, entry]) =>
            other.toLowerCase() !== phrase.toLowerCase() &&
            "retiredBy" in entry &&
            entry.retiredBy.decision === decision &&
            key(entry.retiredBy.because) === spoken,
        )
        .map(([other]) => other);
      assert.deepEqual(
        sameWords,
        [],
        `${JSON.stringify(phrase)} quotes ${decision} in the same words as ${sameWords.join(" and ")}, so one of the two entries carries a quote it did not choose`,
      );
      // The limit, stated here rather than left for the next reader to discover: these three read
      // the quote against the phrase, so they prove the quote speaks of this wording. They cannot
      // prove it is the sentence that refuses it. Another sentence of the right decision that
      // happens to name the same word - D66 has two sentences about `missing`, and either would
      // answer for `agent missing` here - passes, and is caught only by reading the decision. The
      // copy attack on the frame's approved sentences is open for the same reason: `src/editor/
      // frame-sentences.ts` says at its top, and D70 records, that a false sentence written into
      // the frame's sources and onto the approved list together passes every test here.
      // The surface has a limit of its own, and it is not "handles filenames". It refuses a match
      // whose letters live in a token shaped like data - a slash, a dot, an underscore, a hyphen, a
      // digit, a capital inside a word - so three things still answer for a phrase word and are not
      // caught here. A path or file name written as ordinary words ("the team target test") is
      // prose. A backticked span holding an ordinary word is a mention, and a mention counts: a
      // ruling refuses `missing` by writing `missing`, and excluding mentions would strike the
      // sentences that do the refusing, measured at seven of the twelve authorities losing their
      // only hold on their phrase and `model missing` left with no admissible sentence in D66 at
      // all. And an inflection answers for the word it inflects, so `teams` serves `team`. Each of
      // the three proves the sentence speaks of the wording; none proves it refuses it.
    } else {
      assert.ok(
        authority.refusedShape.length > 60,
        `${JSON.stringify(phrase)} is refused as a shape, so the shape has to be described well enough to argue with`,
      );
    }
  }
});

test("every sentence the bar forgives is a sentence the code actually speaks", () => {
  // An allowlist is data rather than an assertion, so an entry nobody draws fails nothing on its own and
  // keeps forgiving its phrase after the wording has moved on. Two entries reached this list by being typed
  // from a ruling about a sentence this tree did not yet contain, which is why presence in the source, and
  // not anyone's memory of an approval, is what earns a place here.
  const unspoken = BAR_ONLY.filter((sentence) => !srcFiles().some((file) => spellingsOf(file, sentence).length > 0));
  assert.deepEqual(
    unspoken,
    [],
    `the bar forgives ${String(unspoken.length)} sentence(s) no file under src/ spells: ${unspoken.join(" | ")}`,
  );
});

test("every forbidden phrase is refused on a screen that forbids its class", () => {
  const suspended = wordingScopedPhrases();
  for (const kind of CLAIM_CLASSES) {
    const row = STATE_ROWS.find((each) => each.forbidden.includes(kind));
    for (const phrase of CLAIMS[kind].phrases) {
      // An allowance suspends its phrase for every surface, so a suspended phrase is refused by the
      // allowance's own three conditions rather than here. Anything else has to be caught saying it.
      if (suspended.has(phrase.toLowerCase())) continue;
      assert.ok(row !== undefined, `no row forbids the ${kind} class, so its phrases forbid nothing`);
      assert.throws(
        () => assertNoForbiddenClaims(row as StateRow, "a planted screen", [phrase]),
        /does not establish/,
        `${kind} lists ${JSON.stringify(phrase)} and no screen is refused for drawing it, which makes the phrase decoration rather than a guard`,
      );
    }
  }
});
