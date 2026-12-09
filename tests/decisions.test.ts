// The decision record must point at decisions that exist, wherever a citation is written and however it
// is spelled.
//
// An entry cites another by number, and a reader who follows a citation that was never written finds
// nothing and has no way to tell whether the rule is missing or the number is wrong. D54 did exactly
// that, citing a D53 that lives only on the S8 branch, so the citation is checked rather than trusted.
// A number that is not the record's has to say, in its own sentence, which branch it lives on and that
// it lands with that slice.
//
// Both halves of that check were once narrower than the thing they guard, which is the failure this
// repository keeps meeting: it read exactly one file, `dev-docs/decisions.md`, and matched exactly one
// spelling, `\bD(\d+)\b`. A citation in a source comment, and one written `D 71`, both left it green at
// 670/670. It now walks the repository's own text and admits a space, a hyphen or a dash between the
// letter and the number, because a reader who sees `D 71` follows it to D71. What it does not read is
// bytes under a generated or vendored directory, whose contents no author here is citing.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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

/** Every extension an author of this repository writes in, and so every place a citation can be typed. */
const TEXT_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json", ".md", ".css", ".yaml", ".yml", ".sh"];
/** Generated or vendored bytes: nobody cites a decision from them, and their hashes can look like one. */
const SKIPPED_DIRECTORIES = ["node_modules", "dist", "coverage"];
/** A lockfile's digests can put `D` and digits between separators by chance, which is not a citation. */
const SKIPPED_FILES = ["package-lock.json"];

/** The repository's own text, as paths relative to its root. Dot-directories are skipped: `.git` holds
 *  history and `.orca` holds the types the host generates, neither of which anyone cites from. */
function textFiles(dir: string, prefix = ""): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || SKIPPED_DIRECTORIES.includes(entry.name)) continue;
      found.push(...textFiles(join(dir, entry.name), relative));
      continue;
    }
    if (!entry.isFile() || SKIPPED_FILES.includes(entry.name)) continue;
    if (!TEXT_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) continue;
    found.push(relative);
  }
  return found;
}

/**
 * The citations in one text, however they are spelled. `NFKC` folds fullwidth and other compatibility
 * forms to ASCII digits, and the separator class admits a space, a hyphen or any of the dashes between
 * the letter and the number: a reader who sees `D 71` follows it to D71, so a guard that matches only
 * `D71` verifies the spelling it was written against rather than the thing it guards.
 */
function citations(text: string): { readonly value: string; readonly sentence: string }[] {
  const normalised = text.normalize("NFKC");
  const found: { value: string; sentence: string }[] = [];
  for (const match of normalised.matchAll(/\bD[\s\u2010-\u2015\u2212-]*(\d+)\b/g)) {
    const value = match[1];
    if (value === undefined) continue;
    const from = Math.max(normalised.lastIndexOf(". ", match.index), normalised.lastIndexOf("\n", match.index)) + 2;
    const to = normalised.indexOf(". ", match.index);
    found.push({
      value,
      sentence: normalised.slice(from, to < 0 ? normalised.length : to + 2).replace(/\s+/g, " ").trim(),
    });
  }
  return found;
}

test("every decision the tree cites is a decision the record makes", () => {
  const normalisedRecord = readFileSync(`${repoRoot}/dev-docs/decisions.md`, "utf8").normalize("NFKC");
  const defined = new Set(
    [...normalisedRecord.matchAll(/^\*\*D[\s\u2010-\u2015\u2212-]*(\d+) - /gm)].map((match) => match[1] ?? ""),
  );
  assert.ok(defined.size > 40, `the record should hold the decisions it has accrued, found ${defined.size}`);

  const files = textFiles(repoRoot);
  // A sweep that opened nothing, or matched nothing, would certify every citation in the repository at
  // once and look exactly like this one passing. Both counts are asserted before the verdict, so the
  // guard cannot earn its green by checking nothing.
  assert.ok(files.length > 40, `the sweep read ${String(files.length)} files, which is not this repository's own text`);
  const dangling: string[] = [];
  let seen = 0;
  for (const file of files) {
    for (const citation of citations(readFileSync(join(repoRoot, file), "utf8"))) {
      seen += 1;
      if (defined.has(citation.value)) continue;
      // A rule that genuinely lives on a branch that has not merged yet may be named, as long as the
      // sentence says where it is and that it arrives with that slice.
      if (/\bbranch\b/.test(citation.sentence) && /\blands with\b|will become\b/.test(citation.sentence)) continue;
      dangling.push(`${file}: ${citation.value}: ${citation.sentence}`);
    }
  }
  assert.ok(
    seen > 20,
    `the sweep read ${String(files.length)} files and found ${String(seen)} citations, which means the pattern matches nothing and certifies nothing`,
  );
  assert.deepEqual(dangling, [], "a citation a reader cannot follow is a rule this record does not make");
});

test("what the record says the item's command does is what the command does", () => {
  const record = readFileSync(`${repoRoot}/dev-docs/decisions.md`, "utf8");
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
  // What the command actually answers with, read once off the module's syntax tree. Every passage below is
  // held to *these* words, which is the difference between equality and prohibition. The guard used to forbid
  // the readings somebody thought to ban, and the re-review of `3851493` walked through that at 670/670 by
  // saying the same false thing as `repeating the row's clause in brackets as a navigation hint` - the pattern
  // asked for the word `repeats`. A paraphrase is not a near miss under equality: it is not the truth, and it
  // fails by name. D72 records the rule and the limit stated below.
  const spoken = exportedString("OPEN_TEAM_SENTENCE");
  const [, d27] = entries[0]!;
  const quoted = /"([^"]+)"/.exec(d27)?.[1];
  assert.equal(
    quoted,
    spoken,
    `the record's sentence for the item's command is not the sentence the worker answers with: the record says ${JSON.stringify(quoted)} and src/worker/main.ts exports ${JSON.stringify(spoken)}`,
  );
  for (const [name, text] of entries) {
    assert.match(
      text,
      /OPEN_TEAM_SENTENCE/,
      `${name} has stopped naming the constant the command answers with, so its account of the command can no longer be checked against the code`,
    );
    // Carrying the words is what closes the hole a list of forbidden phrases cannot: there is no paraphrasing
    // the command's sentence here, because the sentence has to be present as the code speaks it.
    assert.ok(
      text.includes(spoken),
      `${name} no longer carries the command's sentence word for word, so its account of the command has become a paraphrase somebody wrote rather than the words src/worker/main.ts speaks`,
    );
    // These patterns are the second net, not the closure: each names a reading `tests/worker.test.ts` already
    // forbids, so a record that says one of them sends the next reader into a red test. A passage can hold the
    // exact quote above and still assert one of these beside it, and only the pattern catches that.
    assert.doesNotMatch(
      text,
      /opens the current team file|repeats [^.;]*in brackets|naming the panel and the problem count/,
      `${name} describes the item's command opening a file, repeating a count, or repeating the row's clause in brackets - none of which the command does, and the suite forbids all three`,
    );
  }

  // The row type's own doc comment is what the next author of the table reads, so it is held to the same three
  // things as the record: it names the constant, it carries the constant's words, and it does not claim the
  // command repeats a clause or opens a file. A rule that lives only in a comment is a rule somebody improves
  // away, and this one was: the comment carried the old behaviour after the code left it.
  const tableSource = readFileSync(join(repoRoot, "tests/state-table.ts"), "utf8");
  const barAt = tableSource.indexOf("bar?: { text: string");
  assert.notEqual(barAt, -1, "StateRow's bar field has been renamed or removed, so the comment that teaches its rules hangs over nothing");
  const opened = tableSource.lastIndexOf("/**", barAt);
  const closed = tableSource.lastIndexOf("*/", barAt);
  assert.ok(opened !== -1 && closed > opened, "no doc comment sits above StateRow's bar, so the rules it taught have gone unwritten");
  // The comment wraps, so both sides are compared with their runs of whitespace folded: a line break inside the
  // quoted sentence is a wrap, not a different sentence. A doc comment also carries a `*` down each line, and
  // those bullets are decoration rather than text: left in, they sit inside a quoted sentence and turn the
  // code's own words into something the code never said - which is the first thing this check caught, on the
  // comment it was written for.
  const fold = (text: string) => text.replace(/^[ \t]*\*[ \t]?/gm, "").replace(/\s+/g, " ").trim();
  const barDoc = fold(tableSource.slice(opened + 3, closed));
  assert.match(
    barDoc,
    /OPEN_TEAM_SENTENCE/,
    "the comment above StateRow's bar no longer names the constant the item's command answers with, so whoever edits a row's `says` next has nothing to check it against",
  );
  assert.ok(
    barDoc.includes(fold(spoken)),
    "the comment above StateRow's bar no longer carries the command's sentence word for word, so the next author of a row's `says` is being handed somebody's paraphrase of it",
  );
  assert.doesNotMatch(
    barDoc,
    /in brackets|opens the current team file/,
    "the comment above StateRow's bar says the item's command repeats the row's clause in brackets or opens a file, and it does neither",
  );
  // The limit, stated beside the check rather than left to be discovered: equality proves the words these
  // passages quote are the words the code speaks. It says nothing about anything else those passages assert,
  // and a paragraph can quote perfectly and be wrong beside the quote. See D72.
});

test("the writer's boundary is written where the writer is read", () => {
  const record = readFileSync(`${repoRoot}/dev-docs/decisions.md`, "utf8");
  const start = record.indexOf("**D75 - ");
  assert.notEqual(start, -1, "the record holds no D75, so the writer's half of the boundary has nowhere to be recorded");
  const rest = record.slice(start);
  const stop = rest.search(/\n(?=\*\*D\d+ - |## )/);

  const writerSource = readFileSync(join(repoRoot, "src/worker/fs-writer.ts"), "utf8");
  const at = writerSource.indexOf("export function writeFileIfChanged(");
  assert.notEqual(at, -1, "writeFileIfChanged has been renamed or removed, so the comment that states the boundary hangs over nothing");
  const opened = writerSource.lastIndexOf("/**", at);
  const closed = writerSource.lastIndexOf("*/", at);
  assert.ok(opened !== -1 && closed > opened, "no doc comment sits above writeFileIfChanged, so the boundary it states has gone unwritten");

  // Both sides wrap, so runs of whitespace are folded and the comment's `*` bullets are stripped: a
  // line break inside a sentence is a wrap rather than a second sentence, and a bullet left inside a
  // quoted sentence turns it into words nobody wrote.
  const fold = (text: string) => text.replace(/^[ \t]*\*[ \t]?/gm, "").replace(/\s+/g, " ").trim();
  const d75 = fold(stop < 0 ? rest : rest.slice(0, stop));
  const doc = fold(writerSource.slice(opened + 3, closed));

  // Three sentences, required word for word in both places. Which layer guarantees what is the kind of
  // thing a caller leans on without asking, and every finding in this slice has been a limit that
  // lived in nobody's prose. A paraphrase is not near enough: "the writer checks the file before it
  // writes" reads true beside either boundary and leaves a caller deciding ownership on their own.
  const BOUNDARY: readonly string[] = [
    "The writer guarantees an observation: the three-way question is always asked, and no caller can fabricate the answer or edit the bytes behind it.",
    "The writer does not decide whose file the path is: called directly, it replaces a file it can read.",
    "Ownership is `installOwnedFile`'s policy, and a caller that needs an ownership decision goes through `installOwnedFile` rather than the writer.",
  ];
  for (const sentence of BOUNDARY) {
    assert.ok(
      d75.includes(sentence),
      `D75 no longer carries ${JSON.stringify(sentence)} word for word, so the record no longer states which half of a write is whose`,
    );
    assert.ok(
      doc.includes(sentence),
      `the comment above writeFileIfChanged no longer carries ${JSON.stringify(sentence)} word for word, so a caller who uses the writer directly is not being told what it does not do`,
    );
  }
  // The two layers named in both places: a paragraph that says the writer has no ownership policy
  // without saying who does leaves the reader to guess, and the guess is usually the writer.
  for (const [name, text] of [["D75", d75], ["the comment above writeFileIfChanged", doc]] as const) {
    assert.match(text, /installOwnedFile/, `${name} states the writer's limit without naming the layer that owns the ownership decision`);
  }
  // What this check does not do, stated beside it: it proves these sentences stand in both places, and
  // nothing about the rest of either paragraph. `tests/fs-writer.test.ts`'s "a readable foreign file is
  // the writer's to replace and the installer's to refuse" is what shows the two layers answer as the
  // sentences say they do.
});

test("the pairing rule is written where both doors are read", () => {
  const record = readFileSync(`${repoRoot}/dev-docs/decisions.md`, "utf8");
  const start = record.indexOf("**D75 - ");
  assert.notEqual(start, -1, "the record holds no D75, so the pairing rule has nowhere to be recorded");
  const rest = record.slice(start);
  const stop = rest.search(/\n(?=\*\*D\d+ - |## )/);

  // Both sides wrap, so runs of whitespace fold and a comment's `*` bullets come off. Bold marks the
  // sentence that carries a rule, and a reader does not read the asterisks, so they fold away too.
  const fold = (text: string) => text.replace(/^[ \t]*\*[ \t]?/gm, "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  const d75 = fold(stop < 0 ? rest : rest.slice(0, stop));
  const writerSource = readFileSync(join(repoRoot, "src/worker/fs-writer.ts"), "utf8");
  const installerSource = readFileSync(join(repoRoot, "src/worker/mcp-copy.ts"), "utf8");
  const docAbove = (source: string, marker: string, label: string): string => {
    const at = source.indexOf(marker);
    assert.notEqual(at, -1, `${marker} has been renamed or removed, so the comment that states ${label} hangs over nothing`);
    const opened = source.lastIndexOf("/**", at);
    const closed = source.lastIndexOf("*/", at);
    assert.ok(opened !== -1 && closed > opened, `no doc comment sits above ${marker}, so ${label} has gone unwritten`);
    return fold(source.slice(opened + 3, closed));
  };
  const policy = docAbove(writerSource, "export function writeObservedFile(", "what a policy write owes the answer it was handed");
  const bytes = docAbove(writerSource, "export function observedBytes(", "what a settled answer may still be used for");
  const outcome = docAbove(writerSource, "export type WriteOutcome =", "whose look an outcome rests on");
  const installer = docAbove(installerSource, "export function installOwnedFile(", "what an install does with a pairing it cannot honour");

  // Each sentence is required word for word in the record and beside the code it describes. A paraphrase
  // is not near enough: "the writer checks the answer before it writes" reads true whether or not the
  // refusal lands before the folder, which is the half a caller cannot see from outside the module.
  const PAIRING: readonly string[] = [
    "A policy write goes through `writeObservedFile`, which requires the answer to be this module's own, asked at this path, of this adapter, and settled by no earlier write, and refuses before the folder is made, before any temp file is opened and before any rename.",
    "A refused pairing retires the judgement rather than patching it: `installOwnedFile` takes the whole ownership decision again from a fresh observation, and an install that cannot pair within `PAIRING_ATTEMPTS` rounds reports `blocked` instead of writing.",
    "A settled answer is evidence for nothing further: `observedBytes` withholds its bytes once a write has decided on them, so one answer settles one question at either door.",
    "Every outcome says whose look at the path it rests on: `reobserved` is `false` when the write decided from the answer it was handed and `true` when it asked the filesystem again.",
  ];
  const PLACES: readonly (readonly [string, string])[] = [
    ["D75", d75],
    ["the comment above writeObservedFile", policy],
  ];
  // Each sentence has its own second home, because each is read at a different door.
  const SECOND: readonly (readonly [string, string])[] = [
    ["the comment above writeObservedFile", policy],
    ["the comment above installOwnedFile", installer],
    ["the comment above observedBytes", bytes],
    ["the comment above WriteOutcome", outcome],
  ];
  PAIRING.forEach((sentence, index) => {
    for (const [name, text] of [PLACES[0], SECOND[index]] as const) {
      assert.ok(
        text.includes(sentence),
        `${name} no longer carries ${JSON.stringify(sentence)} word for word, so the rule about which answer a write may lean on lives in only one of the two places a reader looks`,
      );
    }
  });

  // The internal invariant, recorded once and pinned by a test rather than by prose alone: an answer that
  // says bytes are in hand has them, so the branch saying otherwise stays what it is, a tripwire.
  assert.ok(
    d75.includes("A handle with no bytes behind it is a programming error, not an I/O condition, and the `blocked` wording it produces is a tripwire rather than a diagnosis."),
    "D75 no longer records the never-issued answer as this module's own fault rather than an I/O condition, so a reader cannot tell the tripwire from a filesystem answer",
  );
  const writerTests = readFileSync(join(repoRoot, "tests/fs-writer.test.ts"), "utf8");
  assert.match(
    writerTests,
    /every answer that says bytes are in hand carries them, so the no-bytes branch stays a tripwire/,
    "the invariant that keeps the no-bytes branch narrow is asserted by no test, so the branch can widen in silence",
  );
  for (const [name, text] of [["D75", d75], ["the comment above installOwnedFile", installer]] as const) {
    assert.match(text, /PAIRING_ATTEMPTS/, `${name} describes the retry without naming the bound that keeps it honest`);
  }
  assert.match(d75, /reobserved/, "D75 says an outcome names whose look it rests on without naming the field that does it");
});

test("the permission-bit limit is a limit of its own, not a clause of the rename window", () => {
  const record = readFileSync(`${repoRoot}/dev-docs/decisions.md`, "utf8");
  const start = record.indexOf("**D75 - ");
  assert.notEqual(start, -1, "the record holds no D75, so the limits an install keeps open have nowhere to be recorded");
  const rest = record.slice(start);
  const stop = rest.search(/\n(?=\*\*D\d+ - |## )/);
  const d75 = (stop < 0 ? rest : rest.slice(0, stop)).replace(/\s+/g, " ");

  // Which bullet a claim sits in is part of what the claim is. The rename window is a race no mechanism
  // available here can close, and it is accepted; the permission bits are a question this module declines
  // to answer at all, and the run stops on it. Told one inside the other, a reader takes the refusal for
  // another accepted race and the code that takes it looks like overreach rather than the decision.
  const bullets = (stop < 0 ? rest : rest.slice(0, stop))
    .split("\n- ")
    .slice(1)
    .map((bullet) => bullet.replace(/\s+/g, " ").trim());
  const stated = bullets.filter((bullet) => bullet.startsWith("Permission bits are attested together with the bytes"));
  assert.equal(
    stated.length,
    1,
    `the record states the permission-bit limit in ${stated.length} of the limits D75 lists, where it is a limit of its own`,
  );
  // What the limit has to say, so that a bullet that merely mentions bits cannot stand in for it: the
  // mechanism, the refusal it produces, and the outcome a widened file gets.
  assert.match(stated[0], /`WriteFs\.mode`/, "the permission-bit limit names no single source for the bits question");
  assert.match(stated[0], /`WriteModeUnknown`/, "the permission-bit limit does not say what the writer throws when the bits are unknowable");
  assert.match(stated[0], /`blocked`/, "the permission-bit limit does not say what an install reports when it cannot settle the bits");
  assert.match(stated[0], /`unverified` rather than `installed`/, "the permission-bit limit lets a widened file be reported as a success");
  assert.match(stated[0], /cannot do is learn the bits of a file that stands under a link/, "the permission-bit limit no longer names what this module cannot do, which is the limit rather than the mechanism");

  // And it is not the window limit wearing a new hat.
  const windowed = bullets.find((bullet) => bullet.startsWith("The state and the rename are two operations"));
  assert.ok(windowed !== undefined, "the rename-window limit has gone out of the record, so the two limits cannot be told apart");
  assert.doesNotMatch(
    windowed,
    /permission bits|mode/i,
    "the permission-bit limit has been folded into the rename-window limit, where a reader takes a refusal the code takes on purpose for the race the code cannot close",
  );
  // The two temp sentences belong to the failure report, not to either limit.
  assert.match(d75, /calls it a temp name that was already taken and says this call wrote nothing to it/, "the record no longer separates a temp name that was taken from this call's own temp file");
  assert.match(d75, /is named as this call's temp file/, "the record no longer names the residue a write that got as far as the open leaves behind");
});

test("the switch's pre-door `unchanged` is a limit of its own, with its way out priced", () => {
  const record = readFileSync(`${repoRoot}/dev-docs/decisions.md`, "utf8");
  const start = record.indexOf("**D75 - ");
  assert.notEqual(start, -1, "the record holds no D75, so the limits an install keeps open have nowhere to be recorded");
  const rest = record.slice(start);
  const stop = rest.search(/\n(?=\*\*D\d+ - |## )/);
  const limits = stop < 0 ? rest : rest.slice(0, stop);
  const d75 = limits.replace(/\s+/g, " ");

  // A limit a reader can wave through is a limit that shares a paragraph with something else. This one
  // is the sole place the word `unchanged` is spoken with no look at the file behind it, so it is a
  // bullet of its own, and the count in the record's own headings is part of the claim: four became
  // five when it arrived, and a heading that still says four is a heading that has swallowed it.
  assert.match(d75, /keeps five limits in the open/, "D75's title no longer counts the limits it keeps open, so a limit can be dropped without the count saying so");
  assert.match(d75, /Five limits, stated rather than assumed\./, "the limits section no longer states how many it holds, which is what lets one be folded into a neighbour unnoticed");
  const bullets = limits
    .split("\n- ")
    .slice(1)
    .map((bullet) => bullet.replace(/\s+/g, " ").trim());
  const stated = bullets.filter((bullet) => bullet.startsWith("The member switch says `unchanged` before the door"));
  assert.equal(
    stated.length,
    1,
    `the record states the toggle's pre-door answer in ${stated.length} of the limits D75 lists, where it is a limit of its own`,
  );

  // What the bullet has to say, in order: where the word is spoken, what it therefore is, why nothing
  // follows it, and how to take it back. A bullet that merely mentions the switch satisfies none of
  // these, and each of the four is a thing a reviewer could otherwise talk past.
  const bullet = stated[0];
  assert.match(bullet, /`setMemberEnabled` in `src\/worker\/main\.ts`/, "the limit does not name the guard that speaks the word, so a reader cannot find it");
  assert.match(bullet, /without reaching `writeProposal`/, "the limit does not say the save door is never entered");
  assert.match(bullet, /the file is asked nothing/, "the limit does not say the file is asked nothing at all");
  assert.match(bullet, /neither the entry, nor the bytes, nor the bits/, "the limit leaves open which of the three questions went unasked");
  assert.match(bullet, /the switch's claim about one field/, "the limit does not say what kind of claim the word is");
  assert.match(bullet, /not the door's attestation/, "the limit lets the switch's word be read as the door's attestation of the file");
  assert.match(bullet, /no write, no folder, no temp file and no rename/, "the limit does not state the absence that makes the word safe rather than lucky");
  assert.match(bullet, /the member toggle for a value the file already holds is answered before the door, and asks the file nothing/, "the limit names no test for the absence it claims");
  assert.match(bullet, /record empty across the whole press/, "the limit does not say the test measures that absence on the write adapter rather than arguing it");
  assert.match(bullet, /Deleting that early return/, "the limit does not name the way back out");
  assert.match(bullet, /the suite accepts it today/, "the limit does not say the way out is open now rather than someday");
  assert.match(bullet, /comes back a refusal where it now answers a no-op/, "the limit does not price the way out, which is what keeps it from being taken on a whim");
  assert.match(bullet, /`WriteFs\.mode`/, "the limit does not record the cheaper closing and why it was refused");
  assert.match(bullet, /outside the door/, "the limit does not say that the refused closing put a bits question where the door cannot check it");
  // What the empty record does and does not establish, stated as the record now states it. An earlier draft
  // called it the strongest evidence that no door was opened, and a Verifier showed it is not: a byte-equal
  // press that went in through the door's own front leaves the same record empty. The two claims are
  // carried by two checks now, and the bullet says so.
  assert.match(bullet, /It does not by itself prove the door was never entered/, "the bullet asks the empty record to prove more than it can");
  assert.match(bullet, /a byte-equal press that went through the door would leave the same record empty/, "the reason the record cannot settle that claim is missing, so a reader takes it as settled");
  assert.match(bullet, /the guard sits above the door's `writeProposal` call in `src\/worker\/main\.ts` rather than below it/, "the check that does carry the claim is not named, and evidence and claim have come apart");

  // The price of the way out, measured rather than remembered. Deleting the guard takes two tests down,
  // not one, and the second is this entry's own test: a reader who was promised one file to rewrite finds
  // two, and one of them is the file that made the promise.
  assert.match(bullet, /everything passes but the two tests whose subject is this short-circuit/, "the escape hatch is priced at one test when measuring it fails two");
  assert.match(bullet, /this entry's own test in `tests\/decisions\.test\.ts`/, "the second test that falls is not named, and it is the one that pins this bullet");
  assert.match(bullet, /both are rewritten along with such a change rather than defended against it/, "the record does not say what becomes of the two tests, which is what keeps them from being read as blockers");

  // A pin that asks only whether words are present is satisfied by a sentence that says the opposite with
  // those words, and a Verifier wrote two of them: one that let the link-following read attest the file,
  // one that made the word about the file rather than the field. What follows asks which way each phrase
  // points and refuses the reading this limit exists to keep out, so the assertions bind the claim and not
  // the vocabulary.
  assert.match(bullet, /the word is about a field, not the file/, "the bullet no longer says which of the two the word is about, which is the whole of the limit");
  assert.doesNotMatch(bullet, /the word is about the file/, "the bullet has been turned around: the word is a claim about a member field, and calling it a claim about the file is the error this entry exists to refuse");
  assert.match(bullet, /this is the switch's claim about one field and not the door's attestation/, "the bullet no longer sets the switch's word against the door's attestation, which is the pairing a reviewer needs");
  assert.doesNotMatch(bullet, /claim about the file|and not about a field/, "the bullet now sets the switch's word against something other than the door's attestation of the file");
  assert.match(bullet, /a read that follows a link and asks no bits question cannot attest a file/, "the bullet no longer refuses attestation to a read that follows a link and asks no bits question");
  assert.doesNotMatch(bullet, /a read that follows a link and asks no bits question attests/, "the bullet now says the opposite of the limit: a read that follows a link does not attest a file");
  assert.match(bullet, /what follows it, which is nothing:/, "the bullet no longer says the absence is complete, and a qualified absence is not what makes the word safe");
  assert.doesNotMatch(bullet, /which is (?:largely|mostly|nearly|essentially|pretty much|all but)/, "the absence has been softened from nothing to a degree, which is how a limit like this one goes missing");
  assert.doesNotMatch(bullet, /no write, no folder, no temp file and no rename (?:or|and) (?:some|most)/, "the list of absences has been qualified rather than stated");
  assert.doesNotMatch(bullet, /(?:would|might|could|will|should) accept it|someday|one day/, "the way out has been moved from now to a future tense, where nobody has to pay for it");


  // And it is not one of the other limits wearing a third hat: neither of the two a reader might fold
  // it into may have picked up the switch.
  const windowed = bullets.find((text) => text.startsWith("The state and the rename are two operations"));
  assert.ok(windowed !== undefined, "the rename-window limit has gone out of the record, so the two limits cannot be told apart");
  assert.doesNotMatch(windowed, /switch|setMemberEnabled|toggle/i, "the switch's pre-door answer has been folded into the rename-window limit, where a reader takes a claim about a word for a race about a disk");
  const bits = bullets.find((text) => text.startsWith("Permission bits are attested together with the bytes"));
  assert.ok(bits !== undefined, "the permission-bit limit has gone out of the record, so the two limits cannot be told apart");
  assert.doesNotMatch(bits, /setMemberEnabled|toggle/, "the switch's pre-door answer has been folded into the permission-bit limit, where its absence of a write reads as that limit's refusal to answer a bits question");

  // The guard the bullet points at is the guard in the code, and it still sits above the door: a bullet
  // that names a file and a condition, rather than a line number, stays true through edits, so the
  // pairing has to be checked here instead.
  const workerSource = readFileSync(join(repoRoot, "src/worker/main.ts"), "utf8");
  const at = workerSource.indexOf("export function setMemberEnabled(");
  assert.notEqual(at, -1, "setMemberEnabled has been renamed or removed, so the limit points at a guard nobody can find");
  const body = workerSource.slice(at, workerSource.indexOf("\n}\n", at));
  const early = body.indexOf('if ((loaded.team.members[index]?.enabled !== false) === input.enabled) return { status: "unchanged", team: teamAnswer(deps, target) };');
  const door = body.indexOf("const answer = writeProposal(");
  assert.notEqual(early, -1, "the guard the limit describes is not the guard in `setMemberEnabled`, so the record describes a word the code does not speak");
  assert.notEqual(door, -1, "`setMemberEnabled` no longer reaches the save door, so the limit has nothing left to set apart");
  assert.ok(early < door, "the short-circuit no longer sits above the save door, which is the whole of what this limit records");

  // The test the bullet cites is the test that holds the absence.
  const saveTests = readFileSync(join(repoRoot, "tests/save-contract.test.ts"), "utf8");
  assert.match(
    saveTests,
    /the member toggle for a value the file already holds is answered before the door, and asks the file nothing/,
    "the limit cites a test that no longer exists, so its evidence is a citation rather than a measurement",
  );
});
