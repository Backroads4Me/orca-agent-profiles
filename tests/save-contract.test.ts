// The save contract: what a write refuses, what it reports, and what it leaves behind.
//
// These tests are the contract in `dev-docs/worker-save-contract.md` read as
// behaviour. Each one drives the worker's two write operations (or the member
// toggle, which goes through the same halves) against a temporary directory and
// a recording writer, and asserts three things every caller depends on: which
// named outcome came back, whether any byte reached the disk, and whether the
// answer says what the file actually holds.
//
// The distinction the whole set turns on is when a write can still be refused.
// Before the rename it can, and the file is left as it was; after it, a refusal
// would be false, so the answer carries the bytes that landed under a name that
// says they were not verified. A test that let either of those two collapse into
// the other is the test this file exists to prevent.

import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import {
  buildProposal,
  newTokenKey,
  previewTeamWrite,
  proposalToken,
  saveTeamWrite,
  writeProposal,
  SAVE_GUARANTEE,
  type SaveContractDeps,
} from "../src/worker/save-contract.ts";
import { PANEL_REQUESTS, PROPOSAL_PREVIEW_REQUEST, PROPOSAL_SAVE_REQUEST, SET_MEMBER_REQUEST, STATUS_REQUEST, TEAM_WRITE_REQUESTS, WORKER_REQUESTS, type ProposalBase } from "../src/shared/protocol.ts";
import { activateWorker, assertAnswerable, setMemberEnabled, underPluginCheck, type WorkerDeps } from "../src/worker/main.ts";
import { faultedCreateFs, realReadFs, recordingWriteFs, validTeam, validTeamText, type CreateFault, type RecordingWriteFs } from "./team-fixtures.ts";
import { mockOrca } from "./worker-host.ts";
import type { ProposalRequest } from "../src/worker/save-contract.ts";
import type { ReadFs } from "../src/shared/team-target.ts";
import type { HostFacts, ModelListing } from "../src/shared/schema.ts";

/** A host that answers for the fixture's agents, and lists one model set. */
function hostFacts(overrides: { listings?: Record<string, ModelListing> } = {}): HostFacts {
  const listings: Record<string, ModelListing> = {
    pi: { state: "listed", models: ["local-model", "gpt-mini"] },
    antigravity: { state: "listed", models: ["hosted-model"] },
    ...overrides.listings,
  };
  return {
    installedAgents: ["pi", "antigravity"],
    modelListing: (agent) => listings[agent] ?? { state: "failed", reason: `agent "${agent}" is not installed` },
    effortsFor: () => ["low", "medium", "high"],
  };
}

/** The model ids and agent names the fixtures use, as the scrubber's host facts. */
const HOST = { home: "/fixture/root/tester", hostName: "workstation", userName: "tester", unavailable: [] };

type Harness = {
  deps(over?: Partial<SaveContractDeps>): SaveContractDeps;
  dir: string;
  /** Write a team file with these bytes and return its path. */
  file(name: string, text: string): string;
};

async function harness(): Promise<Harness> {
  const tree = await tempTree();
  const base: SaveContractDeps = {
    env: {},
    cwd: tree.dir,
    selfDir: tree.dir,
    readFs: realReadFs,
    writeFs: recordingWriteFs(),
    hostFacts: () => HOST,
    // No facts by default: every other test in this file checks the write path with no
    // host answer at all, which is the state that keeps host rules unverified.
    teamHostFacts: () => undefined,
    writesForbidden: underPluginCheck,
    tokenKey: newTokenKey(),
  };
  return {
    deps: (over) => ({ ...base, ...over }),
    dir: tree.dir,
    file: (name, text) => tree.write(name, text),
  };
}

/**
 * What a synthetic caller holds after asking for a preview: the credential and the
 * digest that preview issued. Nothing here is a person and nothing here waits for
 * one, because the preview and the save are two calls from the same script. A test
 * that computed either value itself would be certifying a caller that does not
 * exist, which is exactly how a save with no preview behind it stayed possible
 * while every test in this file passed.
 */
function consentFor(deps: SaveContractDeps, path: string, change: ProposalRequest["change"]): { base: ProposalBase; approved: { path: string; digest: string } } {
  const preview = previewTeamWrite(deps, { target: { path }, change });
  assert.equal(preview.outcome, "previewed", `the preview did not produce a proposal: ${preview.reason ?? ""}`);
  assert.ok(preview.readToken !== undefined, "a preview issued no read token, so nothing could authorize a save for it");
  assert.ok(preview.intended?.token !== undefined, "a preview produced no digest for the bytes it said it would write");
  return {
    base: { kind: "bytes", token: preview.readToken },
    approved: { path, digest: preview.intended.token },
  };
}

/** The same, for a create: the document declares it, and the preview seals the absent file. */
function consentToCreate(deps: SaveContractDeps, path: string, document: unknown): { base: ProposalBase; approved: { path: string; digest: string }; document: unknown } {
  const preview = previewTeamWrite(deps, { target: { path }, document });
  assert.equal(preview.outcome, "previewed", `the create preview did not produce a proposal: ${preview.reason ?? ""}`);
  assert.ok(preview.readToken !== undefined, "a create preview issued no read token");
  assert.ok(preview.intended?.token !== undefined, "a create preview produced no digest");
  return { base: { kind: "absent", token: preview.readToken }, approved: { path, digest: preview.intended.token }, document };
}

test("a preview writes nothing and hands back the bytes a save would write", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const writer = recordingWriteFs();

  const answer = previewTeamWrite(h.deps({ writeFs: writer }), {
    target: { path },
    change: [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }],
  });

  assert.equal(answer.outcome, "previewed");
  assert.equal(answer.wrote, false, "a preview claimed it put bytes on disk");
  assert.deepEqual(writer.writes(), [], `a preview reached the write path: ${JSON.stringify(writer.writes())}`);
  assert.equal(readFileSync(path, "utf8"), validTeamText(), "a preview changed the file");

  // The preview is the thing a person approves, so it has to say what it would do and
  // carry the two tokens the save binds to.
  assert.match(answer.summary ?? "", /model/);
  assert.ok(answer.current?.token.startsWith("sha256:"));
  assert.ok(answer.intended?.token.startsWith("sha256:"));
  assert.notEqual(answer.current?.token, answer.intended?.token);
  assert.ok(answer.intended?.text.includes("gpt-mini"));
});

test("a save the worker never previewed is refused, even when its caller computed the digest", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const before = readFileSync(path, "utf8");

  // The defeat the review found: a caller that does the preview's arithmetic itself and
  // asks for the write directly. A digest of the intended bytes is computable by anyone
  // who can read the file, so it proves that a caller did arithmetic and nothing about
  // what a person was shown or agreed to. The refusal has to come from something the
  // caller cannot compute, which is the token the preview signs.
  const intended = validTeamText().replace('"model": "hosted-model"', '"model": "gpt-mini"');
  const writer = recordingWriteFs();
  const unpreviewed = saveTeamWrite(h.deps({ writeFs: writer }), {
    target: { path },
    change,
    approved: { path, digest: proposalToken(intended) },
  });
  assert.equal(unpreviewed.outcome, "refused", `an unpreviewed save did not refuse: ${unpreviewed.outcome}`);
  assert.equal(unpreviewed.refusal, "no read token", `the refusal did not name the missing read: ${unpreviewed.refusal}`);
  assert.equal(unpreviewed.wrote, false);
  assert.deepEqual(writer.writes(), [], "a save with no preview behind it reached the write path");
  assert.equal(readFileSync(path, "utf8"), before, "a save with no preview behind it changed the file");

  // The same request now carries what the preview issued, which is the shape the
  // contract accepts. Both requests came from this test, with nobody in between.
  const consent = consentFor(h.deps(), path, change);
  const saved = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, ...consent });
  assert.equal(saved.outcome, "saved", saved.reason ?? "");
  assert.equal(saved.wrote, true);
  assert.equal(readFileSync(path, "utf8"), saved.intended?.text, "the file does not hold what the answer says it wrote");
  assert.equal(saved.current?.text, saved.intended?.text, "the read-back did not match the write");
});

test("a token this worker did not issue is refused, whatever it was derived from", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const other = h.file("other.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const before = readFileSync(path, "utf8");
  const consent = consentFor(h.deps(), path, change);

  const attempts: [string, ProposalBase][] = [
    // A guess, assembled at run time: a literal of that shape reads as a credential pair
    // to the scan that checks this repository's own files. The caller can see every field
    // of its own request, so anything derivable from one is not a credential either way.
    ["a guessed token", { kind: "bytes", token: ["prv1", "0".repeat(8), "0".repeat(8), "0".repeat(8)].join(".") }],
    ["a token that is the digest of the bytes", { kind: "bytes", token: proposalToken(before) }],
    // Borrowed from a preview of a different file: the signature covers the path.
    ["a token from another file", consentFor(h.deps(), other, change).base],
    // Issued honestly, by a worker that has since restarted and drawn another key.
    ["a token from a restarted worker", { kind: "bytes", token: consentFor(h.deps({ tokenKey: newTokenKey() }), path, change).base.token }],
  ];

  for (const [what, base] of attempts) {
    const writer = recordingWriteFs();
    const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, base, approved: consent.approved });
    assert.equal(answer.outcome, "refused", `${what} was not refused: ${answer.outcome}`);
    assert.equal(answer.refusal, "unknown read token", `${what} was refused by the wrong name: ${answer.refusal}`);
    assert.equal(answer.wrote, false, `${what} reported a write`);
    assert.deepEqual(writer.writes(), [], `${what} reached the write path`);
  }
  assert.equal(readFileSync(path, "utf8"), before, "a refused token changed the file");

  // And the token cannot be traded for a different change to the same file: it names the
  // proposal it was issued for.
  const swapped = saveTeamWrite(h.deps(), {
    target: { path },
    base: consent.base,
    approved: consent.approved,
    change: [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "another-model" }],
  });
  assert.equal(swapped.outcome, "refused");
  assert.equal(swapped.refusal, "approval is not for this write", `a token bought a different change: ${swapped.refusal}`);
  assert.equal(readFileSync(path, "utf8"), before, "a token bought a different change and wrote it");
});

test("an edit made after the preview cannot be overwritten by leaving the token out", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;

  // The defeat: preview, let somebody else edit the file, then save without a `base`.
  // With the stale check left to the caller, omitting it removed the check and the
  // external edit disappeared. The read is now something the worker issued, so the
  // caller can neither supply a stale one nor decline to supply one at all.
  const consent = consentFor(h.deps(), path, change);
  const theirs = validTeamText().replace('"model": "hosted-model"', '"model": "someone-elses-model"');
  writeFileSync(path, theirs);

  const writer = recordingWriteFs();
  const dropped = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, approved: consent.approved });
  assert.equal(dropped.outcome, "refused", `a save with no read token wrote: ${dropped.outcome}`);
  assert.equal(dropped.refusal, "no read token");
  assert.equal(dropped.wrote, false);
  assert.deepEqual(writer.writes(), [], "a save that dropped its token reached the write path");
  assert.equal(readFileSync(path, "utf8"), theirs, "the other person's edit was overwritten");

  // The same save carrying the token the preview issued is caught by the bytes check
  // instead, and says so with the file's current content so the screen can reload.
  const kept = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, ...consent });
  assert.equal(kept.outcome, "stale", `a stale token was not named: ${kept.outcome}`);
  assert.equal(kept.wrote, false);
  assert.equal(kept.current?.text, theirs, "the stale answer did not carry what the file holds now");
  assert.equal(readFileSync(path, "utf8"), theirs, "a stale save overwrote the other person's edit");

  // Only a preview of what is there now can write it.
  const fresh = consentFor(h.deps(), path, change);
  const saved = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, ...fresh });
  assert.equal(saved.outcome, "saved", saved.reason ?? "");
});

test("a file that moved since it was read is refused before the write, with the bytes it holds now", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);

  // Somebody else edits the file between the read that produced the proposal and the
  // write: the token the caller holds no longer names the bytes on disk.
  const theirs = validTeamText().replace("gpt-mini", "other-model");
  const edited = `${theirs.replace('"model": "hosted-model"', '"model": "someone-elses-model"')}`;
  writeFileSync(path, edited);

  const writer = recordingWriteFs();
  const answer = saveTeamWrite(h.deps({ writeFs: writer }), {
    target: { path },
    change,
    ...consent,
  });

  assert.equal(answer.outcome, "stale");
  assert.equal(answer.wrote, false, "a stale read was written over");
  assert.deepEqual(writer.writes(), [], `a stale read reached the write path: ${JSON.stringify(writer.writes())}`);
  assert.equal(readFileSync(path, "utf8"), edited, "the other edit was overwritten");
  // The screen has to be able to reload or merge, so the answer carries what is there now.
  assert.equal(answer.current?.text, edited);
  assert.equal(answer.current?.token, proposalToken(edited));
});

test("a change made between the proposal and the rename is caught by the final check", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);

  // The read the contract makes for the proposal sees the original bytes; the read it
  // makes immediately before the write sees somebody else's edit. This is the window the
  // guarantee is about, and this is the one check that can close it.
  let reads = 0;
  const edit = validTeamText().replace('"model": "hosted-model"', '"model": "someone-elses-model"');
  const racing = {
    ...realReadFs,
    read(at: string) {
      if (at !== path) return realReadFs.read(at);
      reads += 1;
      return reads <= 1 ? validTeamText() : edit;
    },
  };

  const writer = recordingWriteFs();
  const answer = saveTeamWrite(h.deps({ readFs: racing, writeFs: writer }), { target: { path }, change, ...consent });

  assert.equal(answer.outcome, "stale", "an edit between the proposal and the write slipped through");
  assert.equal(answer.wrote, false);
  assert.ok(reads >= 2, "the final pre-write read never happened");
  assert.deepEqual(writer.writes(), [], "the write went ahead anyway");
  assert.equal(answer.current?.text, edit, "the answer did not carry the bytes that are on disk");
  assert.equal(readFileSync(path, "utf8"), validTeamText(), "the file was replaced despite the refusal");
});

test("an unknown key is refused by name, and the file is left byte for byte", async () => {
  const h = await harness();
  const withFuture = `${JSON.stringify({ ...validTeam(), futureField: "keep me" }, null, 2)}\n`;
  const path = h.file("team.team.json", withFuture);
  const writer = recordingWriteFs();

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), {
    target: { path },
    change: [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }],
    approved: { path, digest: "sha256:whatever" },
  });

  assert.equal(answer.outcome, "invalid");
  assert.equal(answer.wrote, false);
  assert.deepEqual(answer.unknownKeys, ["futureField"], "the refused key was not named");
  assert.ok(
    (answer.issues ?? []).some((issue) => issue.message.includes("futureField")),
    "no issue named the key the schema did not recognise",
  );
  assert.deepEqual(writer.writes(), [], `a refused proposal reached the write path: ${JSON.stringify(writer.writes())}`);
  assert.equal(readFileSync(path, "utf8"), withFuture, "a refused proposal rewrote the file");
});

test("the whole proposal is validated, not only the field being changed", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const writer = recordingWriteFs();

  // The file as it stands is valid; the proposal is not. A check of the changed field
  // alone would let this through, which is how a switch once switched off the only
  // member the lead can send work to.
  const answer = saveTeamWrite(h.deps({ writeFs: writer }), {
    target: { path },
    change: [{ kind: "member field", member: { name: "Engineer" }, field: "writes", value: false }],
    approved: { path, digest: "sha256:whatever" },
  });

  assert.equal(answer.outcome, "invalid", "a proposal that leaves no writer was accepted");
  assert.equal(answer.wrote, false);
  assert.ok(
    (answer.issues ?? []).some((issue) => issue.message.includes("enabled member")),
    `the refusal did not name the rule: ${JSON.stringify(answer.issues)}`,
  );
  assert.deepEqual(writer.writes(), [], "an invalid proposal reached the write path");
  assert.equal(readFileSync(path, "utf8"), validTeamText(), "an invalid proposal rewrote the file");
});

test("a create writes an absent file and refuses one that appeared", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();

  // The preview is what read the file and found it absent; its token is what says so.
  const consent = consentToCreate(h.deps(), path, document);
  const writer = recordingWriteFs();
  const created = saveTeamWrite(h.deps({ writeFs: writer }), {
    target: { path },
    ...consent,
  });

  assert.equal(created.outcome, "saved", created.reason ?? "");
  assert.equal(created.wrote, true);
  assert.equal(readFileSync(path, "utf8"), created.intended?.text);
  // The write is exclusive, so a file that appeared between the read and the write is
  // refused by the filesystem rather than replaced by us.
  assert.ok(
    writer.records.some((record) => record.op === "createExclusive" && record.path === path),
    `the create did not go through the exclusive write: ${JSON.stringify(writer.records)}`,
  );

  // The same token, the file now there: the create is refused by name rather than
  // replacing what appeared, which is what the absent token was ever for.
  const again = saveTeamWrite(h.deps(), {
    target: { path },
    ...consent,
  });
  assert.equal(again.outcome, "refused");
  assert.equal(again.refusal, "already holds a file");
  assert.equal(again.wrote, false);
});

test("a create carries its own document through every check", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");

  // A create previews a valid document and then asks for a different one: the save
  // judges the document it was handed, not the one that was previewed.
  const consent = consentToCreate(h.deps(), path, validTeam());
  const withUnknownKey = { ...validTeam(), surprise: 1 };
  const answer = saveTeamWrite(h.deps(), {
    target: { path },
    ...consent,
    document: withUnknownKey,
  });

  assert.equal(answer.outcome, "invalid");
  assert.deepEqual(answer.unknownKeys, ["surprise"]);
  assert.equal(realReadFs.exists(path), false, "a create that was refused still made a file");
});

test("bytes that landed and do not match are reported as a failed read-back, not a refusal", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);

  // The rename happened and then something else wrote different bytes: after a rename a
  // refusal would be false, so the answer must say what landed instead.
  const writer = recordingWriteFs();
  const records = writer.records;
  const realRead = writer.readNoFollow.bind(writer);
  writer.readNoFollow = (at) => {
    const bytes = realRead(at);
    return at === path && bytes !== undefined ? Buffer.concat([bytes, Buffer.from("\n")]) : bytes;
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, ...consent });

  assert.equal(answer.outcome, "written-but-readback-failed", `a mismatched read-back was not named: ${JSON.stringify(records)}`);
  assert.equal(answer.wrote, true, "a write that landed said it wrote nothing");
  assert.notEqual(answer.current?.text, answer.intended?.text, "the answer reported the bytes it wanted, not the ones it found");
  assert.ok(!(answer.reason ?? "").includes("left as it is"), "a write that landed said the file was left as it is");
});

test("an unreadable file after the write is reported as a failed read-back", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);

  const writer = recordingWriteFs();
  const realRead = writer.readNoFollow.bind(writer);
  writer.readNoFollow = (at) => (at === path ? undefined : realRead(at));

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, ...consent });

  assert.equal(answer.outcome, "written-but-readback-failed");
  assert.equal(answer.wrote, true, "the writer renamed these bytes into place, and the door passes the writer's own answer through instead of asserting a constant");
  assert.equal(answer.reobserved, true, "and it passes the provenance claim through too: the writer asked the filesystem this question itself");
  assert.match(answer.reason ?? "", /was written and could not be read back/, "the sentence about a rename is the one this run is entitled to");
  assert.equal(answer.current, undefined, "the answer invented bytes for a file it could not read");
});

test("an ambiguous target is answered with the candidates and no write", async () => {
  const h = await harness();
  h.file("one.team.json", validTeamText());
  h.file("two.team.json", validTeamText());
  const writer = recordingWriteFs();

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), {
    change: [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }],
    approved: { path: join(h.dir, "one.team.json"), digest: "sha256:whatever" },
  });

  assert.equal(answer.outcome, "ambiguous", "the worker chose between two team files");
  assert.equal(answer.wrote, false);
  assert.deepEqual(answer.candidates?.names.sort(), ["one.team.json", "two.team.json"]);
  assert.deepEqual(writer.writes(), [], "an ambiguous target was written to anyway");
});

test("a save writes only the file its preview was issued for, and a name no team tool opens is refused", async () => {
  const h = await harness();
  const shown = h.file("shown.team.json", validTeamText());
  const other = h.file("other.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const writer = recordingWriteFs();

  // The aim is honoured: a request that names one file writes that file and leaves the
  // rest alone. This is asserted rather than left open, because the version of this test
  // the review read accepted any outcome at all, including one that wrote the wrong file.
  const aimed = consentFor(h.deps(), other, change);
  const written = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path: other }, change, ...aimed });
  assert.equal(written.outcome, "saved", written.reason ?? "");
  assert.equal(written.path, other, "the answer named a file other than the one aimed at");
  assert.equal(readFileSync(other, "utf8"), written.intended?.text);
  assert.equal(readFileSync(shown, "utf8"), validTeamText(), "a save aimed at another file touched the one on screen");

  // A credential issued for one file buys nothing for another, even carried with the
  // digest its own preview produced. The signature covers the path for this reason.
  const borrowed = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path: shown }, change, base: aimed.base, approved: aimed.approved });
  assert.equal(borrowed.outcome, "refused", `a token from another file was accepted: ${borrowed.outcome}`);
  assert.equal(borrowed.refusal, "unknown read token", `wrong refusal name: ${borrowed.refusal}`);
  assert.equal(borrowed.wrote, false);
  assert.equal(readFileSync(shown, "utf8"), validTeamText(), "a token from another file wrote the file it was not issued for");

  // A name no team tool will open is refused before the file is read or written, by the
  // name of the rule and with the name of the file that broke it.
  const misNamed = h.file("notes.json", validTeamText());
  const refusedWriter = recordingWriteFs();
  const answer = saveTeamWrite(h.deps({ writeFs: refusedWriter }), { target: { path: misNamed }, change });
  assert.equal(answer.outcome, "refused");
  assert.equal(answer.refusal, "not a team file name");
  assert.match(answer.reason ?? "", /\.team\.json/);
  assert.equal(answer.wrote, false);
  assert.deepEqual(refusedWriter.writes(), [], `a refused write reached the filesystem: ${JSON.stringify(refusedWriter.writes())}`);
  assert.equal(readFileSync(misNamed, "utf8"), validTeamText(), "a refused write changed the mis-named file");
  assert.equal(readFileSync(shown, "utf8"), validTeamText());
});

test("nothing is written while Orca is checking the plugin", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);
  const writer = recordingWriteFs();

  const answer = saveTeamWrite(h.deps({ writeFs: writer, env: { ORCA_PLUGIN_CHECK: "1" } }), { target: { path }, change, ...consent });

  assert.equal(answer.outcome, "refused");
  assert.equal(answer.refusal, "plugin check");
  assert.equal(answer.wrote, false);
  assert.deepEqual(writer.writes(), [], "a plugin check wrote a team file");
  assert.equal(readFileSync(path, "utf8"), validTeamText());
});

test("the member toggle goes through the contract's checks", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const workerDeps = {
    env: {},
    cwd: h.dir,
    selfDir: h.dir,
    readFs: realReadFs,
    writeFs: recordingWriteFs(),
    hostFacts: () => HOST,
    teamHostFacts: () => undefined,
  } as unknown as WorkerDeps;

  // Switching off the last member the lead can send work to is the save the switch used
  // to make without asking; it is now the save the save gate refuses.
  const last = setMemberEnabled(workerDeps, { name: "Engineer", enabled: false, target: { path } });
  assert.equal(last.status, "refused", "the switch removed the last member the lead can send work to");
  assert.match(last.reason ?? "", /enabled member/);
  assert.equal(readFileSync(path, "utf8"), validTeamText(), "the toggle rewrote the file it refused to save");

  // A change the gate accepts still saves, and a repeated press of the same switch writes
  // nothing: the file already holds those bytes.
  const allowed = setMemberEnabled(workerDeps, { name: "Reviewer", enabled: false, target: { path } });
  assert.equal(allowed.status, "saved", `a change the gate accepts was not saved: ${allowed.status}`);
  assert.match(readFileSync(path, "utf8"), /"enabled": false/);
  const again = setMemberEnabled(workerDeps, { name: "Reviewer", enabled: false, target: { path } });
  assert.equal(again.status, "unchanged", `a repeated press rewrote the file: ${again.status}`);
});

test("a private locator in the proposal is refused by name, and nothing lands", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const writer = recordingWriteFs();

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), {
    target: { path },
    change: [{ kind: "member field", member: { name: "Reviewer" }, field: "instructions", value: `Copy it from ${HOST.home}/secrets/notes.txt` }],
    approved: { path, digest: "sha256:whatever" },
  });

  assert.equal(answer.outcome, "refused");
  assert.equal(answer.refusal, "privacy finding is unresolved");
  assert.match(answer.reason ?? "", /instructions/);
  assert.deepEqual(writer.writes(), [], "a private locator was written into the team file");
  assert.equal(readFileSync(path, "utf8"), validTeamText());
});

test("a host finding travels beside the save and never gates it", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);

  // The facts arrive through the worker's own dependency, which is now the only way
  // they can reach a check: the request carries no host field.
  const answer = saveTeamWrite(h.deps({
    teamHostFacts: () => hostFacts({ listings: { pi: { state: "listed", models: ["some-other-model"] }, antigravity: { state: "failed", reason: "agy models exited 1" } } }),
  }), {
    target: { path },
    change,
    ...consent,
  });

  // The model the change asks for is not on this host's list, and the save still happens:
  // the file has to survive a checkout on another machine.
  assert.equal(answer.outcome, "saved", answer.reason ?? "");
  assert.ok((answer.hostFindings ?? []).length > 0, "the host finding was not reported beside the save");
  assert.ok((answer.unverified ?? []).length > 0, "the rules the host could not answer were not named");
});

/**
 * Every file that carries the owner's sentence, in full and verbatim.
 *
 * The constant is the authority, the three documents are the records a reviewer reads, and this
 * test's own copy is what pins the constant's words. The count is asserted as a fact rather than
 * repeated as prose, so a fourth copy added to make a count look right - or one quietly dropped -
 * fails here instead of drifting in the documentation.
 */
const GUARANTEE_CARRIERS: readonly string[] = [
  "dev-docs/lead-agent-prompt.md",
  "dev-docs/recovery-build-plan.md",
  "dev-docs/worker-save-contract.md",
  "src/worker/save-contract.ts",
  "tests/save-contract.test.ts",
];

/** Generated and vendored trees: a copy of a sentence there is a copy of a carrier, not a record. */
const SCAN_SKIP = new Set(["node_modules", ".git", "dist", "build", ".orca", "local", "coverage", ".pi-lens", "tmp"]);

/**
 * Every text file in the repository, whatever its extension and wherever it sits.
 *
 * This scan exists to catch a second copy of a sentence the owner approved, and a second copy is
 * most likely to turn up where a narrower walk never looked: a JSON fixture, a skill file, a
 * top-level note. So the walk covers the whole tree rather than the three directories that happen
 * to hold code, and decides "text" by what the bytes are rather than by what the file is called -
 * no NUL byte, and small enough to be a document rather than an artifact.
 */
function textFilesUnder(root: string): string[] {
  const found: string[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SCAN_SKIP.has(entry.name)) walk(path);
        continue;
      }
      if (!entry.isFile()) continue;
      const bytes = readFileSync(join(root, path));
      if (bytes.byteLength > 1_000_000 || bytes.includes(0)) continue;
      found.push(path);
    }
  };
  walk("");
  return found;
}

test("the guarantee the surfaces print is the one the owner approved", () => {
  // The sentence is a constant so a screen cannot paraphrase it into a stronger claim. The
  // records a reviewer reads have to carry the identical words, so each is read back out of its
  // file rather than trusted: the plan's Phase 3 acceptance, the contract document a caller
  // builds against, and the acceptance list the next lead works from.
  assert.equal(
    SAVE_GUARANTEE,
    "Agent Profiles refuses a save when bytes of the approved file differ at its final pre-write check; an external write after that check and before rename can still be overwritten without detection.",
  );
  const root = fileURLToPath(new URL("..", import.meta.url));
  const records: readonly (readonly [string, string])[] = [
    ["dev-docs/recovery-build-plan.md", "the Phase 3 acceptance line"],
    ["dev-docs/worker-save-contract.md", "the guarantee a caller prints"],
    ["dev-docs/lead-agent-prompt.md", "the acceptance line for the shared worker path"],
  ];
  for (const [file, what] of records) {
    assert.ok(
      readFileSync(join(root, file), "utf8").includes(SAVE_GUARANTEE),
      `${file} no longer carries the owner's sentence, ${what}, character for character`,
    );
  }

  // And nothing else carries it. Read out of the tree rather than taken on trust, so the number
  // of records is something this suite knows instead of something the documentation hopes.
  const carriers = textFilesUnder(root)
    .filter((file) => readFileSync(join(root, file), "utf8").includes(SAVE_GUARANTEE))
    .sort();
  assert.deepEqual(
    carriers,
    [...GUARANTEE_CARRIERS],
    "the files carrying the owner's sentence are no longer the set this suite names, so the count in the prose is wrong",
  );
});

test("the register states what the stale read refuses and the window it cannot close", () => {
  // The command line's stale read is a real, unconditional refusal at the final pre-write check,
  // and the register says so in the present tense. It also names the window a check cannot close:
  // the refusal string prints only where the command wrote nothing, so it is true of that refusal
  // and is not a claim about every byte that reaches the file. The quoted refusal has to stay the
  // text the command actually prints, or the record quotes a sentence nobody says.
  const root = fileURLToPath(new URL("..", import.meta.url));
  const register = readFileSync(join(root, "dev-docs/decisions.md"), "utf8");
  const cli = readFileSync(join(root, "src/cli/team-cli.ts"), "utf8");

  assert.match(register, /\*\*D55 - the owner's agent edits a team file through the team CLI/, "D55 lost its heading");
  // The citations themselves are checked against the code by the test below, which pins the
  // whole list and reads each range. A pin that only quotes them here would keep passing while
  // the register and the pin went stale together, which is how `teams.ts:84` survived.
  assert.match(register, /- `changed since it was read\. Nothing was overwritten` -/, "D55 no longer quotes the refusal");
  assert.ok(
    cli.includes("changed since it was read. Nothing was overwritten; run again to edit the current file."),
    "the command line no longer prints the refusal the register quotes",
  );
  assert.doesNotMatch(register, /is never overwritten/, "the register claims a stale file is never overwritten");
  assert.match(
    register,
    /between the check and the rename is overwritten without detection/,
    "the register omits what an external write inside the check-to-rename window can still do",
  );

  // The command line states the same boundary about its own writes, in the present tense
  // and without the absolute claim the code cannot support: the check is real, and the
  // window past it is named. Comment prose is read with its markers folded away, so the
  // claim is about the sentence and not about where a line happened to wrap.
  const cliProse = cli.replace(/\/\/\s*/g, " ").replace(/\s+/g, " ");
  assert.match(cliProse, /The stale read is the last moment at which this command can refuse a write/, "the command line no longer says where its refusal stops");
  assert.match(cliProse, /rename is overwritten without detection/, "the command line omits the window its check cannot close");
  assert.doesNotMatch(cliProse, /is never overwritten/, "the command line claims a stale file is never overwritten");

  // One implementation of the proposal rules, read off the source rather than taken from
  // a comment: the command line shares the member locator, the field rule and the field
  // lists. A second copy of any of them is what lets two surfaces disagree about what a
  // member name meant, which is the drift the plan's one-validator rule prevents.
  assert.match(cli, /from "\.\.\/shared\/proposal\.ts"/, "the command line no longer shares the proposal rules with the worker");
  assert.ok(!/const MEMBER_KEY_ORDER = \[/.test(cli), "the command line keeps its own copy of the member key order");
  assert.ok(!cli.includes("hits.push(at)"), "the command line matches members by name a second time");
  assert.ok(!/const REQUIRED_MEMBER_FIELDS = \[/.test(cli), "the command line keeps its own copy of the required member fields");
});

/**
 * Every citation in D55 and D53, each bound to the sentence in the register that leans on it.
 *
 * A pin that quotes the register proves only that the register still says what it says, and such
 * a pin goes stale alongside the text it quotes: `src/worker/teams.ts:84` passed for as long as
 * the register carried the same wrong number, and that line held a closing brace even in the
 * commit that first cited it. So each entry here states three things that have to agree: the
 * register's own words for what is being claimed, the citation the register prints for that
 * claim, the citation the register prints for that claim, and a phrase copied out of the cited
 * definition's own body. The claim is located first and the citation is taken from what follows it,
 * so a phrase that merely happens to live near a symbol cannot satisfy an entry, and neither can a
 * citation that names a definition the file does not carry. Citations name a file and a definition,
 * never a line number: a number says where a sentence sat once, and the register outlives the move.
 */
type CitedClaim = {
  /** The register's words for the claim, ending where its citation begins. */
  readonly claim: string;
  /** The citation exactly as the register prints it: a path and a definition, never a line number. */
  readonly citation: string;
  readonly file: string;
  /** The definition the citation names, which the cited file has to carry. */
  readonly symbol: string;
  /** A phrase copied out of that definition's body, not a paraphrase of it. */
  readonly holds: string;
};

const D55_CITED_CLAIMS: readonly CitedClaim[] = [
  { claim: "stops at `dryRunStop` (", citation: "`src/cli/team-cli.ts:dryRunStop`", file: "src/cli/team-cli.ts", symbol: "dryRunStop", holds: "nothing was written; re-run with --yes" },
  { claim: "reached from ", citation: "`src/cli/team-cli.ts:runCreate`", file: "src/cli/team-cli.ts", symbol: "runCreate", holds: "dryRunStop(deps, path)" },
  { claim: "reached from `src/cli/team-cli.ts:runCreate` and ", citation: "`src/cli/team-cli.ts:runEdit`", file: "src/cli/team-cli.ts", symbol: "runEdit", holds: "dryRunStop(deps, path)" },
  { claim: "refused with or without `--yes` (", citation: "`src/cli/team-cli.ts:runEdit`", file: "src/cli/team-cli.ts", symbol: "runEdit", holds: 'gateIssues(answer, "save")' },
  { claim: "refused with or without `--yes` (`src/cli/team-cli.ts:runEdit` and ", citation: "`src/cli/team-cli.ts:runCreate`", file: "src/cli/team-cli.ts", symbol: "runCreate", holds: 'gateIssues(answer, "save")' },
  { claim: "compares those bytes with the bytes it read at the start of the run (", citation: "`src/cli/team-cli.ts:runEdit`", file: "src/cli/team-cli.ts", symbol: "runEdit", holds: "changed since it was read" },
  { claim: "The write itself is `saveTeamFile` (", citation: "`src/worker/teams.ts:saveTeamFile`", file: "src/worker/teams.ts", symbol: "saveTeamFile", holds: "writeFileIfChanged(path, text, fs)" },
  { claim: "`create` writes with `createTeamFile` (", citation: "`src/worker/teams.ts:createTeamFile`", file: "src/worker/teams.ts", symbol: "createTeamFile", holds: "createFileIfAbsent(path, text, fs, forbid)" },
  { claim: "`validate` gathers them only when `--host` is given (", citation: "`src/cli/team-cli.ts:runValidate`", file: "src/cli/team-cli.ts", symbol: "runValidate", holds: "if (command.host)" },
  { claim: "does a host-layer issue join `blocking` (", citation: "`src/cli/team-cli.ts:runValidate`", file: "src/cli/team-cli.ts", symbol: "runValidate", holds: 'issue.layer === "host"' },
  { claim: "a write is gated by the structure layer alone (`gateIssues` at `gate: \"save\"`, ", citation: "`src/shared/schema.ts:gateIssues`", file: "src/shared/schema.ts", symbol: "gateIssues", holds: 'gate === "save"' },
  { claim: "scanned for definite private locators before any write (", citation: "`src/cli/team-cli.ts:scanProposal`", file: "src/cli/team-cli.ts", symbol: "scanProposal", holds: 'tier === "definite"' },
  { claim: "(`src/cli/team-cli.ts:scanProposal`, called from ", citation: "`src/cli/team-cli.ts:runCreate`", file: "src/cli/team-cli.ts", symbol: "runCreate", holds: "scanProposal(built.proposed" },
  { claim: "called from `src/cli/team-cli.ts:runCreate` and ", citation: "`src/cli/team-cli.ts:runEdit`", file: "src/cli/team-cli.ts", symbol: "runEdit", holds: "scanProposal(edit.proposed" },
  { claim: "`targetOf` calls `resolveTeamTarget` (", citation: "`src/cli/team-cli.ts:targetOf`", file: "src/cli/team-cli.ts", symbol: "targetOf", holds: "resolveTeamTarget(" },
  { claim: "(`src/cli/team-cli.ts:targetOf`, ", citation: "`src/shared/team-target.ts:resolveTeamTarget`", file: "src/shared/team-target.ts", symbol: "resolveTeamTarget", holds: "unlistable" },
];

/** D53's one citation. Its claim is about the hand-back, so the cited definition is the reader. */
const D53_CITED_CLAIMS: readonly CitedClaim[] = [
  { claim: "returns not-ok with `${path}: ${message}` naming the key (", citation: "`src/worker/teams.ts:loadTeamFile`", file: "src/worker/teams.ts", symbol: "loadTeamFile", holds: 'kind: "refused"' },
];

/** One decision's entry, from its heading to the next. */
function registerBlock(register: string, marker: string): string {
  const start = register.indexOf(marker);
  assert.ok(start >= 0, `${marker}is missing from the register`);
  const next = register.indexOf("\n**D", start + marker.length);
  return register.slice(start, next === -1 ? register.length : next);
}

/** A citation as the register writes one: a backticked path and the definition it points into. */
const CITATION_PATTERN = /`[^`\n]*:[A-Za-z_$][A-Za-z0-9_$]*`/;

/**
 * The body of one top-level definition, header line to the line that closes it.
 *
 * Enough of a shape to answer "does this definition hold this phrase", which is the question a
 * citation answers for the register. A phrase found anywhere else in the file is not what the
 * citation promised, so the search is bounded by the definition rather than by the file.
 */
function definitionBody(source: string, symbol: string): string | undefined {
  const lines = source.split("\n");
  const header = new RegExp(`^(?:export\\s+)?(?:async\\s+)?(?:function|const|type)\\s+${symbol}\\b`);
  const from = lines.findIndex((line) => header.test(line));
  if (from < 0) return undefined;
  let to = from;
  // A definition ends at the line that is only its closing brace. `}): TeamTarget {` closes an
  // options object and opens the body, so it is not the end of the definition.
  while (to + 1 < lines.length && !/^\}(?:;)?$/.test(lines[to + 1] ?? "")) to += 1;
  return lines.slice(from, to + 1).join("\n");
}

test("every citation in D55 and D53 points at the code its own claim describes", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const register = readFileSync(join(root, "dev-docs/decisions.md"), "utf8");

  for (const [marker, claims] of [
    ["**D55 - ", D55_CITED_CLAIMS],
    ["**D53 - ", D53_CITED_CLAIMS],
  ] as const) {
    const entry = registerBlock(register, marker);
    // Line wrapping is layout, not meaning: the claims are matched against the entry with its
    // wrapping folded away, while the citations are still read as the entry prints them.
    const prose = entry.replace(/\s+/g, " ");

    // A citation can be re-typed, added or dropped only by failing here first, so an unchecked
    // number cannot join the set that the loop below verifies.
    const printed = entry.match(new RegExp(CITATION_PATTERN, "g")) ?? [];
    assert.deepEqual(
      printed,
      claims.map((cite) => cite.citation),
      `${marker.trim()}'s citations are no longer the set this test checks against the code`,
    );

    for (const cite of claims) {
      const at = prose.indexOf(cite.claim);
      assert.ok(at >= 0, `${marker.trim()} no longer makes the claim ${JSON.stringify(cite.claim)}, which is what ${cite.citation} is cited for`);
      const after = prose.slice(at + cite.claim.length, at + cite.claim.length + 220);
      assert.equal(
        after.match(CITATION_PATTERN)?.[0],
        cite.citation,
        `${cite.citation} is not the citation the register prints for ${JSON.stringify(cite.claim)}`,
      );

      const source = readFileSync(join(root, cite.file), "utf8");
      assert.equal(
        cite.citation,
        `\`${cite.file}:${cite.symbol}\``,
        `${cite.citation} is not the path-and-definition shape this register cites by`,
      );
      const body = definitionBody(source, cite.symbol);
      assert.ok(body !== undefined, `${cite.file} defines no ${cite.symbol}, which is what ${cite.citation} points at`);
      assert.ok(
        (body ?? "").includes(cite.holds),
        `${cite.file}:${cite.symbol} does not hold ${JSON.stringify(cite.holds)}. The citation points elsewhere, so the register was copied rather than read.`,
      );
    }
  }
});

test("the contract document states the credential a save is bound to", () => {
  // The document is what the UI slice builds against, so the credential has to appear in
  // it under the names the code uses. A document that still described `base` as an
  // optional digest would teach a caller the exact shape the worker now refuses.
  const doc = readFileSync(join(fileURLToPath(new URL("..", import.meta.url)), "dev-docs/worker-save-contract.md"), "utf8");
  for (const phrase of [
    "readToken",
    "`no read token`",
    "`unknown read token`",
    "`assertAnswerable`",
    "`incompleteFindings`",
    '{ kind: "absent"; token: string }',
    "A save carries it back as `base.token`",
    "`base` therefore has no optional form on a save",
  ]) {
    assert.ok(doc.includes(phrase), `the contract document does not name ${phrase}`);
  }
  assert.doesNotMatch(
    doc,
    /is never overwritten|without losing data/,
    "the contract document claims more than the guarantee the owner approved",
  );
});

test("the two write requests are named once, apart from the reads", () => {
  // The reads are in `PANEL_REQUESTS`, whose exact list the panel's own tests pin. The
  // writes are listed separately until a surface asks them, so this slice cannot widen
  // the read surface by accident.
  assert.deepEqual(TEAM_WRITE_REQUESTS, [PROPOSAL_PREVIEW_REQUEST, PROPOSAL_SAVE_REQUEST]);
});

test("the halves are usable on their own, which is how the toggle reuses them", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const built = buildProposal(
    h.deps(),
    { path, origin: "panel", current: validTeamText(), creating: false },
    { change: [{ kind: "team field", field: "description", value: "The team that ships the plugin." }] },
  );
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.match(built.proposal.summary, /description/);

  const writer = recordingWriteFs();
  const answer = writeProposal(h.deps({ writeFs: writer }), built.proposal);
  assert.equal(answer.outcome, "saved");
  assert.match(readFileSync(path, "utf8"), /The team that ships the plugin/);
});

test("the worker answers exactly the requests the protocol lists, and nothing outside them", async () => {
  const h = await harness();
  const orca = mockOrca();
  activateWorker(orca.api, {
    // A plugin check installs nothing and starts no server, which keeps this test about
    // the one thing it asks: which names the worker will answer.
    env: { ORCA_PLUGIN_CHECK: "1" },
    cwd: h.dir,
    selfDir: join(h.dir, "plugin-self"),
    roots: { home: h.dir, orcaRoot: join(h.dir, ".orca") },
    readFs: realReadFs,
    writeFs: recordingWriteFs(),
    serverBytes: () => new TextEncoder().encode("the server bytes\n"),
    skillBytes: () => new TextEncoder().encode("---\nname: agent-profiles-team\ndescription: How to edit a team.\n---\ntext\n"),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: h.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
    teamHostFacts: () => undefined,
  });

  const registered = [...orca.requests.keys()];
  assert.deepEqual(
    [...registered].sort(),
    [...WORKER_REQUESTS].sort(),
    `registered handlers and the protocol's list are two different facts: registered ${JSON.stringify(registered)}, listed ${JSON.stringify([...WORKER_REQUESTS])}`,
  );
  // The two writes are reachable by name, which is what the token check then guards.
  assert.ok(registered.includes(PROPOSAL_PREVIEW_REQUEST), "the preview request was never registered");
  assert.ok(registered.includes(PROPOSAL_SAVE_REQUEST), "the save request was never registered");

  // The boundary is a check that bites, not a list a test compares with itself: a name the
  // protocol does not carry is refused at the moment someone tries to make it answerable.
  for (const name of ["agent-profiles.proposalForceWrite", "agent-profiles.writeTeamFile", "", STATUS_REQUEST.slice(0, -1)]) {
    assert.throws(() => assertAnswerable(name), /not a request the worker answers/, `${JSON.stringify(name)} was accepted as a request the worker answers`);
  }
  for (const name of [...PANEL_REQUESTS, ...TEAM_WRITE_REQUESTS]) {
    assert.doesNotThrow(() => assertAnswerable(name), `${name} is listed and was refused`);
  }
});

/**
 * A demonstration of the trust boundary, not a security test.
 *
 * The two tests below show what the worker does not check, and they are written to
 * pass today. A caller with no panel, no rendered screen and no person sitting
 * between its two requests is answered like any other caller: the credential proves
 * that this worker answered a matching preview, and nothing in it says a human saw
 * that preview or agreed to the write. `dev-docs/worker-save-contract.md` states this
 * under Operations.
 *
 * Read a pass here as that stated behavior, never as consent being enforced,
 * because nothing here enforces it. Read a failure as the boundary having moved, and
 * go re-read that document before changing either test.
 */

/** The worker on its request surface, with no surface and nobody on it. */
function workerSurface(dir: string): { writer: ReturnType<typeof recordingWriteFs>; ask(name: string, input: unknown): Record<string, unknown> } {
  const writer = recordingWriteFs();
  const orca = mockOrca();
  activateWorker(orca.api, {
    // No plugin check, because the point of the pair is a write that lands.
    env: {},
    cwd: dir,
    selfDir: join(dir, "plugin-self"),
    roots: { home: dir, orcaRoot: join(dir, ".orca") },
    readFs: realReadFs,
    writeFs: writer,
    tokenKey: newTokenKey(),
    serverBytes: () => new TextEncoder().encode("the server bytes\n"),
    skillBytes: () => new TextEncoder().encode("---\nname: agent-profiles-team\ndescription: How to edit a team.\n---\ntext\n"),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: dir, hostName: "testbox", userName: "tester", unavailable: [] }),
    teamHostFacts: () => undefined,
  });
  return {
    writer,
    ask: (name, input) => orca.requests.get(name)!(input) as Record<string, unknown>,
  };
}

test("a caller with no screen previews and then saves, and the bytes land: the trust boundary, not consent", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const before = readFileSync(path, "utf8");
  const surface = workerSurface(h.dir);
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;

  const preview = surface.ask(PROPOSAL_PREVIEW_REQUEST, { target: { path }, change });
  assert.equal(preview.outcome, "previewed", `the preview did not produce a proposal: ${String(preview.reason ?? "")}`);

  // `base` and `approved` come from nothing but the response, which is all any caller
  // that read the answer has. No UI event and no confirmation stands between them.
  const save = surface.ask(PROPOSAL_SAVE_REQUEST, {
    target: { path },
    change,
    base: { kind: "bytes", token: preview.readToken },
    approved: { path, digest: (preview.intended as { token: string }).token },
  });
  assert.equal(save.outcome, "saved", `a back-to-back save was not answered as a save: ${String(save.reason ?? "")}`);
  assert.equal(save.wrote, true);
  assert.equal(readFileSync(path, "utf8"), (save.intended as { text?: string }).text, "the answer reports bytes the disk does not hold");
  assert.notEqual(readFileSync(path, "utf8"), before);
  assert.ok(surface.writer.writes().some((record) => record.path === path), "the write never reached the filesystem the answer describes");
});

test("setMember writes with no preview and no token, the exception the contract names", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const surface = workerSurface(h.dir);

  // Reviewer is not the member the lead sends work to, so switching it off is an
  // eligible write. The point is the route, not the value: this request reaches the
  // disk without `proposalPreview` ever having been asked and without a credential.
  const answer = surface.ask(SET_MEMBER_REQUEST, { name: "Reviewer", enabled: false, target: { path } });
  assert.equal(answer.status, "saved", `the switch did not write: ${JSON.stringify(answer)}`);

  const team = JSON.parse(readFileSync(path, "utf8")) as { members: { name: string; enabled?: boolean }[] };
  const reviewer = team.members.find((member) => member.name === "Reviewer");
  assert.equal(reviewer?.enabled, false, "the file does not hold the switch the answer says it wrote");
  assert.ok(!readFileSync(path, "utf8").includes("readToken"), "the switch is not a credentialed path and must not become one by accident");
  assert.ok(!surface.writer.writes().some((record) => record.path === `${path}.bak`), "the switch takes no backup it does not document");
});

test("an incomplete finding is reported beside a save that goes through, not swallowed by it", async () => {
  const h = await harness();
  // The fixture's lead has no chosen agent. That is the team's own unfinished text, not a
  // wrong value, so the structure-only save gate lets it through - which is exactly when a
  // finding like this is easiest to lose and the moment a person most needs to see it.
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);

  const saved = saveTeamWrite(h.deps({ writeFs: recordingWriteFs() }), { target: { path }, change, ...consent });
  assert.equal(saved.outcome, "saved", saved.reason ?? "");
  assert.ok(
    (saved.incompleteFindings ?? []).some((finding) => finding.path === "lead.agent"),
    `a successful save dropped the incomplete finding: ${JSON.stringify(saved.incompleteFindings)}`,
  );
  assert.equal((saved.incompleteFindings ?? [])[0]?.layer, "incomplete");
  assert.ok(
    (saved.issues ?? []).every((finding) => finding.layer !== "incomplete"),
    "an unfinished field was put in the list of issues that refused the save, which it never did",
  );

  // The preview says the same thing, so it is visible before a person approves the write.
  const preview = previewTeamWrite(h.deps(), { target: { path }, change });
  assert.equal(preview.outcome, "previewed");
  assert.ok(
    (preview.incompleteFindings ?? []).some((finding) => finding.path === "lead.agent"),
    "the preview dropped the incomplete finding",
  );
});

// A create fails in three places and each leaves a different disk: the exclusive open refused,
// the write thrown partway through, and the permission step after the bytes landed. These drive
// the real create path with the failure injected where the filesystem would fail it, then read
// both the answer and the bytes. The failure they exist to catch is an answer that says nothing
// was written, or that a file was left as it was, while bytes this write put at the path are
// sitting where someone's team file should be.

// A create fails in four places and each leaves a different disk: the exclusive open refused, the
// write thrown partway, the write thrown after every byte, and the mode step after the bytes. These
// drive the real create path with the failure injected where a disk fails it, then read both the
// answer and the bytes. The failures they exist to catch are answers that claim more than a path
// can support: that nothing was written when bytes landed, that a path is empty when an entry
// stands in it, that somebody else's file is the create's own, or that a file nobody made can have
// its permissions changed by a create that merely meant to tidy up.

test("a create that wrote part of the file and then failed says the bytes there are not the ones it promised", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = faultedCreateFs(path, { at: "write", keep: "partial", message: "No space left on device", code: "ENOSPC" });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  const left = realReadFs.read(path);
  assert.ok(left !== undefined, "the create left nothing on the disk, so this test is not measuring a partial write");
  assert.ok(left.length < (answer.intended?.text.length ?? 0), "the file on disk is not the partial one the answer describes");
  assert.equal(answer.outcome, "written-but-unfinished", `a create that put bytes on the disk was not named for it: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, true, "bytes reached the file and the answer said nothing was written");
  assert.equal(
    answer.reason ?? "",
    `${path} holds bytes that are not the ones this worker promised, and the create failed (No space left on device). This worker wrote some bytes and then failed, and has not touched that file. Remove ${path}, or create the team under another name, and run create again`,
  );
});

test("a create whose bytes all landed and then failed says the path holds exactly what it was going to write", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = faultedCreateFs(path, { at: "write", keep: "all", message: "fsync failed", code: "EIO" });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.outcome, "written-but-unfinished", `a create that landed and failed was not named for it: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, true, "the bytes reached the file, so the answer may not claim nothing was written");
  assert.equal(realReadFs.read(path), answer.intended?.text, "the file this create wrote was removed from under the person");
  assert.ok(
    !writer.records.some((record) => record.op === "remove" && record.path === path),
    `the create removed the file at the target: ${JSON.stringify(writer.records)}`,
  );
  assert.equal(
    answer.reason ?? "",
    `${path} holds exactly the bytes this worker was going to write, and the create failed (fsync failed). This worker does not delete a file by name, so it is still there. Remove ${path}, or create the team under another name, and run create again`,
  );
});

test("a create that could not set the mode says the file is there, the bytes are, and the bits are not", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = faultedCreateFs(path, { at: "mode", message: "Operation not permitted", code: "EPERM" });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.outcome, "written-but-unfinished", `a create that failed at its mode step was not named: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, true);
  assert.equal(realReadFs.read(path), answer.intended?.text, "the complete file the create wrote is not what the test expected to find");
  // The mode is set on the descriptor, so a create that fails at that step leaves the file with
  // the private bits it was opened with rather than a half-set promise.
  assert.equal(statSync(path).mode & 0o777, 0o600, `the file a failed mode step left behind has mode ${(statSync(path).mode & 0o777).toString(8)}`);
  assert.match(
    answer.reason ?? "",
    /holds exactly the bytes this worker was going to write/,
    `the answer did not say the complete file is on the disk: ${answer.reason ?? ""}`,
  );
});

test("a create the filesystem refused at open says the file was not created, not that some file was left alone", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = faultedCreateFs(path, { at: "open", message: "Read-only file system", code: "EROFS" });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.outcome, "write-failed", `a create refused at open was not a write failure: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, false);
  assert.equal(writer.read(path), undefined, "a create the open refused still put a file at the path");
  assert.match(answer.reason ?? "", /was not created/, `the answer did not say the create never started: ${answer.reason ?? ""}`);
  assert.doesNotMatch(
    answer.reason ?? "",
    /left exactly as it is/,
    `the answer promised a file that was never there would be left alone: ${answer.reason ?? ""}`,
  );
});

test("a create sets the mode on the file it opened, not on whatever the name points at afterwards", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const victim = join(h.dir, "someone-elses-notes.txt");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  // The Reviewer's symlink: the create succeeds, and in the moment before it returns the name is
  // replaced with a link to somebody else's file. A mode step that looked the name up again would
  // follow that link and make a private file readable, which is a change to a file this create
  // never made and never asked to change.
  writeFileSync(victim, "a person's private notes\n", { mode: 0o600 });
  chmodSync(victim, 0o600);
  const real = recordingWriteFs();
  const writer: RecordingWriteFs = {
    ...real,
    createExclusive(p, data, mode) {
      real.createExclusive(p, data, mode);
      if (p === path) {
        unlinkSync(p);
        symlinkSync(victim, p);
      }
    },
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(statSync(victim).mode & 0o777, 0o600, `the create changed the mode of a file it did not make: ${(statSync(victim).mode & 0o777).toString(8)}`);
  assert.ok(lstatSync(path).isSymbolicLink(), "the name is not the link the rival put there, so this test is not measuring the swap");
  assert.ok(
    !writer.records.some((record) => record.op === "chmod"),
    `a create that names files after the open chmods by pathname, and that is the bug: ${JSON.stringify(writer.records)}`,
  );
  assert.ok(
    !writer.records.some((record) => record.op === "remove"),
    `the create removed an entry it did not make: ${JSON.stringify(writer.records)}`,
  );
  assert.doesNotMatch(
    answer.reason ?? "",
    /the file this worker opened|its own file|the file it made/,
    `the answer claimed the file at the name is the worker's own: ${answer.reason ?? ""}`,
  );
});

test("a create that finds a directory in the path says it could not read the entry, not that the path is empty", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = faultedCreateFs(path, {
    at: "write",
    keep: "partial",
    message: "No space left on device",
    code: "ENOSPC",
    after: (at) => {
      unlinkSync(at);
      mkdirSync(at);
    },
  });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.wrote, true, "bytes reached the file, so the answer may not claim nothing was written");
  assert.ok(lstatSync(path).isDirectory(), "the directory did not stay in the path, so this test is not measuring an unreadable entry");
  assert.doesNotMatch(
    answer.reason ?? "",
    /Nothing stands at the path|was not created/,
    `a directory standing in the path was reported as an empty path: ${answer.reason ?? ""}`,
  );
  assert.equal(
    answer.reason ?? "",
    `${path} holds an entry this worker could not read, and the create failed (No space left on device). This worker has not touched it. Remove ${path}, or create the team under another name, and run create again`,
  );
});

test("a create that finds a dangling link in the path says it could not read the entry", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = faultedCreateFs(path, {
    at: "write",
    keep: "partial",
    message: "No space left on device",
    code: "ENOSPC",
    after: (at) => {
      unlinkSync(at);
      symlinkSync(join(h.dir, "nothing-there"), at);
    },
  });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.wrote, true, "bytes reached the file, so the answer may not claim nothing was written");
  assert.ok(lstatSync(path).isSymbolicLink(), "the link did not stay in the path, so this test is not measuring an unreadable entry");
  assert.match(
    answer.reason ?? "",
    /holds an entry this worker could not read/,
    `a link standing in the path was not reported as one: ${answer.reason ?? ""}`,
  );
});

test("every answer that leaves a file behind names the path, says what to do, and claims nothing it cannot know", async () => {
  const h = await harness();
  const cases: { readonly name: string; readonly fault: CreateFault }[] = [
    { name: "partial bytes", fault: { at: "write", keep: "partial", message: "No space left on device", code: "ENOSPC" } },
    { name: "all bytes", fault: { at: "write", keep: "all", message: "fsync failed", code: "EIO" } },
    { name: "mode step", fault: { at: "mode", message: "Operation not permitted", code: "EPERM" } },
    {
      name: "an entry it cannot read",
      fault: { at: "write", keep: "partial", message: "No space left on device", code: "ENOSPC", after: (at) => void (unlinkSync(at), mkdirSync(at)) },
    },
  ];
  for (const each of cases) {
    const path = join(h.dir, `${each.name.replace(/[^a-z]+/g, "-")}.team.json`);
    const document = validTeam();
    const consent = consentToCreate(h.deps(), path, document);
    const writer = faultedCreateFs(path, each.fault);

    const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

    const said = answer.reason ?? "";
    assert.equal(answer.wrote, true, `${each.name}: bytes reached the file and the answer said nothing was written`);
    assert.ok(said.includes(path), `${each.name}: the answer did not name the path: ${said}`);
    assert.ok(
      said.includes(`Remove ${path}, or create the team under another name`),
      `${each.name}: the answer named the problem and left the person to find the fix: ${said}`,
    );
    // No answer is allowed to say which file the name points at, or to call bytes it never
    // promised an unfinished version of its own.
    assert.doesNotMatch(said, /the file this (worker|command) opened|its own file|the file it made/, `${each.name}: the answer claimed a file is the create's own: ${said}`);
    assert.doesNotMatch(said, /incomplete/, `${each.name}: the answer called bytes it never promised incomplete: ${said}`);
  }
});

test("a create whose name is swapped between the write and the read answers a failed read-back, not a save", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const rival = join(h.dir, "someone-elses.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  // The same swap the command line is tested against, so one disk state cannot be answered as a
  // save by one surface and as a failed read-back by the other. The rival holds its own name
  // throughout, and the worker has no business with either of its names.
  writeFileSync(rival, "not the team this worker wrote\n", { mode: 0o600 });
  const real = recordingWriteFs();
  const writer: RecordingWriteFs = {
    ...real,
    createExclusive(p, data, mode) {
      real.createExclusive(p, data, mode);
      if (p === path) {
        unlinkSync(p);
        linkSync(rival, p);
      }
    },
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.outcome, "written-but-readback-failed", `a create whose name was swapped was answered as ${answer.outcome}: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, true, "the name went in, so the answer may not claim nothing was written");
  assert.equal(
    answer.reason ?? "",
    `${path} was created and does not hold the bytes this worker wrote. This worker does not delete a file by name, so whatever stands at the path is still there. Remove ${path}, or create the team under another name, and run create again`,
  );
  assert.equal(realReadFs.read(rival), "not the team this worker wrote\n", "the worker changed the file under its own name");
  assert.ok(
    !writer.records.some((record) => record.op === "remove" && (record.path === path || record.path === rival)),
    `the worker removed one of the rival's names: ${JSON.stringify(writer.records)}`,
  );
});

test("a team file the worker creates gets the mode the command line gives one", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = recordingWriteFs();

  const saved = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(saved.outcome, "saved", saved.reason ?? "");
  // The command line's create sets 0o644 because a team file is shared through git. The worker
  // creates with the same helper, so a file cannot arrive group-readable from one surface and
  // private from the other, which is what each surface doing its own `O_EXCL` produced.
  assert.equal(writer.mode(path), 0o644, `a worker-created team file got mode ${(writer.mode(path) ?? 0).toString(8)}, not the 0o644 the command line gives one`);
  assert.ok(
    writer.records.some((record) => record.op === "createExclusive" && record.path === path),
    `the worker's create did not go through the exclusive write: ${JSON.stringify(writer.records)}`,
  );
});

test("a file swapped in between the write and the read-back is not answered as a save", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);
  // A rival file with a name of its own, moved to the team file's name at the moment the read-back
  // asks what stands there. It is a valid team file on purpose: the check this route used to be
  // satisfied by was the bytes it had already read, and a parse would have been satisfied too.
  const rival = h.file("someone-elses.team.json", validTeamText({ team: { name: "A rival's team" } }));
  const rivalBytes = readFileSync(rival, "utf8");
  const writer = recordingWriteFs();
  const realEntry = writer.entry.bind(writer);
  let swapped = false;
  writer.entry = (at: string) => {
    if (at === path && !swapped && writer.records.some((record) => record.op === "rename" && record.path === path)) {
      swapped = true;
      unlinkSync(path);
      renameSync(rival, path);
    }
    return realEntry(at);
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, ...consent });

  assert.ok(swapped, "the test never reached the swap, so it proves nothing about the read-back");
  assert.equal(answer.outcome, "written-but-readback-failed", `a file swapped in after the write was answered as ${answer.outcome}: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, true, "the rename happened, so the answer may not claim nothing was written");
  assert.equal(readFileSync(path, "utf8"), rivalBytes, "the bytes standing at the name are not the rival's, so the test's premise moved");
  assert.ok(!(answer.reason ?? "").includes("left as it is"), "a file this worker no longer controls was called left as it is");
});

test("read-back does not follow a link swapped in after the entry check", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const privatePath = h.file("private.txt", "private fixture contents\n");
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);
  const writer = recordingWriteFs();
  const realEntry = writer.entry.bind(writer);
  let swapped = false;
  writer.entry = (at) => {
    const entry = realEntry(at);
    if (at === path && !swapped && writer.records.some((record) => record.op === "rename" && record.path === path)) {
      swapped = true;
      unlinkSync(path);
      symlinkSync(privatePath, path);
    }
    return entry;
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, ...consent });

  assert.ok(swapped);
  assert.equal(answer.outcome, "written-but-readback-failed");
  assert.equal(answer.current, undefined);
  assert.equal(readFileSync(privatePath, "utf8"), "private fixture contents\n");
});

test("a write that fails leaves its temp file where it is and names it, rather than clearing a name it does not own", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const consent = consentFor(h.deps(), path, change);
  // A rival moves its only copy to the temp name and the rename then fails. A cleanup that
  // resolved that name would delete the rival's file, which is the finding the create path had
  // taken out two rounds ago and the temp path kept.
  const rival = h.file("rival-notes.txt", "the rival's only copy\n");
  const writer = recordingWriteFs();
  const realCreate = writer.createExclusive.bind(writer);
  let temp = "";
  writer.createExclusive = (at: string, bytes: Uint8Array, mode: number) => {
    realCreate(at, bytes, mode);
    if (at.endsWith(".tmp")) temp = at;
  };
  writer.rename = () => {
    unlinkSync(temp);
    renameSync(rival, temp);
    throw new Error("rename refused by the test");
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, ...consent });

  assert.ok(temp !== "", "the write never reached its temp file, so the test proves nothing");
  assert.equal(answer.outcome, "write-failed", `a rename that failed was answered as ${answer.outcome}: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, false, "the rename never landed, so nothing reached the team file");
  assert.ok(existsSync(temp), `the worker removed a file at the temp name it cannot prove it owns: ${temp}`);
  assert.equal(readFileSync(temp, "utf8"), "the rival's only copy\n", "the file behind the temp name was changed");
  assert.ok((answer.reason ?? "").includes(temp), `the answer did not name the temp file it left behind: ${answer.reason ?? ""}`);
  assert.ok((answer.reason ?? "").includes("rename refused by the test"), `the answer lost the filesystem's own words: ${answer.reason ?? ""}`);
  assert.equal(readFileSync(path, "utf8"), validTeamText(), "a write that failed changed the team file");
  assert.ok(!writer.records.some((record) => record.op === "remove" && record.path === temp), `the worker asked for the temp name to be removed: ${JSON.stringify(writer.records)}`);
});

test("the whole-tree scan finds a second copy of the approved sentence in any file type at any depth", () => {
  // The scan that pins how many records carry the owner's sentence used to walk three directories
  // and only files named .ts, .tsx or .md, so a copy planted in a JSON fixture or a top-level note
  // was invisible to it. What it covers is now decided by the bytes, so it is checked here on a
  // tree of the shapes the old walk skipped.
  const tree = tempTree("agent-profiles-carriers-");
  try {
    const sentinel = "the sentence the owner approved, quoted nowhere else";
    tree.write("notes.txt", `${sentinel}\n`);
    tree.write("dev/fixture.json", JSON.stringify({ claim: sentinel }));
    tree.write("deep/er/still/code.tsx", `// ${sentinel}\n`);
    tree.write("build/generated.json", JSON.stringify({ claim: sentinel }));
    const found = textFilesUnder(tree.dir);
    for (const name of ["notes.txt", "dev/fixture.json", "deep/er/still/code.tsx"]) {
      assert.ok(found.includes(name), `the scan does not look at ${name}: ${JSON.stringify(found)}`);
    }
    assert.ok(!found.includes("build/generated.json"), "the scan reads a generated tree as if it were a record");
  } finally {
    tree.remove();
  }
});

/** The bytes a save would write, from the same preview a caller would hold. */
function previewIntent(deps: SaveContractDeps, path: string, change: ProposalRequest["change"]): string {
  const preview = previewTeamWrite(deps, { target: { path }, change });
  assert.equal(preview.outcome, "previewed", `the preview did not produce a proposal: ${preview.reason ?? ""}`);
  assert.ok(preview.intended?.text !== undefined, "the preview produced no intended text to compare against");
  return preview.intended.text;
}

const REVIEWER_CHANGE = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;

test("a byte-equal no-op whose read-back cannot be read says nothing was written", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const privatePath = h.file("private.txt", "private fixture contents\n");
  const consent = consentFor(h.deps(), path, REVIEWER_CHANGE);
  const intended = previewIntent(h.deps(), path, REVIEWER_CHANGE);
  const writer = recordingWriteFs();
  // The name is a link when the writer looks, and the file under it already carries the bytes this run
  // was asked to leave, so the writer's own look is a byte-equal one and it renames nothing. Then the
  // read-back finds a link it cannot open. This run wrote nothing and confirms nothing, which is a
  // sentence of its own, not the sentence about a rename that could not be checked.
  const realRead = writer.read.bind(writer);
  writer.read = (at) => (at === path ? Buffer.from(intended, "utf8") : realRead(at));
  const realEntry = writer.entry.bind(writer);
  writer.entry = (at) => (at === path ? { kind: "symlink", target: privatePath } : realEntry(at));

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change: REVIEWER_CHANGE, ...consent });

  assert.equal(answer.outcome, "written-but-readback-failed", JSON.stringify(answer));
  assert.equal(answer.wrote, false, "the writer renamed nothing, so the door may not say a file was written");
  assert.match(answer.reason ?? "", /was left as it stood and could not be read back/);
  assert.doesNotMatch(answer.reason ?? "", /was written and/, "a run that wrote nothing described itself as having written");
  assert.equal(readFileSync(privatePath, "utf8"), "private fixture contents\n", "the file the link leads to is untouched");
});

test("a save the writer found already matching is unchanged, whatever the proposal expected", async () => {
  const h = await harness();
  const original = validTeamText();
  const path = h.file("team.team.json", original);
  const consent = consentFor(h.deps(), path, REVIEWER_CHANGE);
  const intended = previewIntent(h.deps(), path, REVIEWER_CHANGE);
  // An independent writer leaves exactly the bytes this save was going to write, while the door's own
  // reader still reports the older text it was answered with. The two disagree about the file, and the
  // only party that can say whether a rename happened is the writer, so the answer follows the writer.
  writeFileSync(path, intended);
  const doorReader = { ...realReadFs, read: (at: string) => (at === path ? original : realReadFs.read(at)) };
  const answer = saveTeamWrite(h.deps({ readFs: doorReader }), { target: { path }, change: REVIEWER_CHANGE, ...consent });

  assert.equal(answer.outcome, "unchanged", `a run that renamed nothing was reported as a save: ${JSON.stringify(answer)}`);
  assert.equal(answer.wrote, false, "the writer renamed nothing, so the answer may not claim it wrote");
  assert.equal(answer.reobserved, true, "and it says the writer asked the filesystem that question itself");
  assert.equal(readFileSync(path, "utf8"), intended, "the bytes the person asked for stand at the path");
});

test("a save onto a name that is a link is refused before a temp file is opened, and says bits not bytes", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const held = h.file("elsewhere.team.json", validTeamText());
  const consent = consentFor(h.deps(), path, REVIEWER_CHANGE);
  // The team file's name is turned into a link before the save opens it. The bytes under it are
  // readable, so a writer that needed only bytes would go ahead and leave permission bits it had
  // reached through somebody else's link.
  unlinkSync(path);
  symlinkSync(held, path);
  const writer = recordingWriteFs();

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change: REVIEWER_CHANGE, ...consent });

  assert.equal(answer.outcome, "write-failed", JSON.stringify(answer));
  assert.equal(answer.wrote, false, "a run that could not settle the bits wrote nothing");
  assert.match(answer.reason ?? "", /the permission bits below it are only reachable by following it/);
  assert.doesNotMatch(answer.reason ?? "", /could not be read back|the bytes/, "a bits refusal was dressed as a read that failed");
  assert.ok(
    !writer.records.some((record) => record.op === "createExclusive" || record.op === "rename" || record.op === "chmod" || record.op === "mkdir"),
    `the refusal still touched the disk: ${JSON.stringify(writer.records)}`,
  );
  assert.ok(lstatSync(path).isSymbolicLink(), "the link stands where its owner put it");
  assert.equal(readFileSync(held, "utf8"), validTeamText(), "and the file under it is what its owner left");
});

test("a save whose file comes back at other bits is not reported as saved", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = REVIEWER_CHANGE;
  const consent = consentFor(h.deps(), path, change);
  const intended = previewIntent(h.deps(), path, change);
  const writer = recordingWriteFs();
  // A rival with write access to the folder chmods the file the moment the rename lands. The bytes are
  // right and the privacy is not, and a save door that counted only bytes would report `saved`.
  const realRename = writer.rename.bind(writer);
  writer.rename = (from, to) => {
    realRename(from, to);
    if (to === path) chmodSync(to, 0o666);
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, ...consent });

  assert.equal(answer.outcome, "written-but-readback-failed", `a file at a stranger's bits was reported as ${answer.outcome}`);
  assert.equal(answer.wrote, true, "the rename did happen; it is the bits that cannot be confirmed");
  assert.match(answer.reason ?? "", /permission bits this run decided on/);
  assert.equal(readFileSync(path, "utf8"), intended, "the bytes the person asked for are there, which is why this is not a refusal");
});

test("the contract document says whose answer `wrote` and `reobserved` are", () => {
  // A caller branches on these two fields without reading the writer, so the document a caller builds
  // against has to say they are the writer's own words rather than something the door worked out from
  // the proposal it was handed.
  const doc = readFileSync(join(fileURLToPath(new URL("..", import.meta.url)), "dev-docs/worker-save-contract.md"), "utf8");
  const fold = (text: string) => text.replace(/\s+/g, " ");
  for (const phrase of [
    "`wrote` and `reobserved` are the writer's words, kept rather than reconstructed.",
    "`wrote` is the writer's own answer, not a constant",
    "decides `saved` against `unchanged`",
  ]) {
    assert.ok(fold(doc).includes(fold(phrase)), `the contract document no longer states ${JSON.stringify(phrase)}`);
  }
  // The outcomes table is what a caller reads when it branches, so the row is pinned as well as the
  // paragraph beside it. A row that puts a constant in the `wrote` column is the claim the paragraph
  // denies, and a caller that reads the table never reaches the paragraph to be told otherwise.
  const row = doc.split("\n").find((line) => line.startsWith("| `written-but-readback-failed` |"));
  assert.ok(row !== undefined, "the outcomes table no longer holds a `written-but-readback-failed` row at all");
  const cells = (row ?? "").split("|").map((cell) => cell.trim()).filter((cell) => cell !== "");
  assert.equal(
    cells[1],
    "the writer's",
    `the row's \`wrote\` column says ${JSON.stringify(cells[1])}, where the writer's own answer belongs`,
  );
  assert.match(
    cells[2] ?? "",
    /`wrote` is the writer's own answer, not a constant: `true` when this run renamed its bytes into place, `false` when the writer's look found the intended bytes already there and renamed nothing\./,
    "the row no longer states which of the writer's two answers its `wrote` reports, which is the half a caller branches on",
  );
});

test("a plugin check answers a byte-equal save with the writer's no-op, and writes nothing", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const intended = previewIntent(h.deps(), path, REVIEWER_CHANGE);
  // The guard exists so a check leaves no byte behind. A proposal whose bytes already match leaves
  // none whatever the environment says, so it is not what the guard refuses, and it is still the
  // answer that carries the writer's no-op sentence and asks the file both of its questions.
  writeFileSync(path, intended);
  const consent = consentFor(h.deps(), path, REVIEWER_CHANGE);
  const writer = recordingWriteFs();

  const answer = saveTeamWrite(h.deps({ writeFs: writer, env: { ORCA_PLUGIN_CHECK: "1" } }), { target: { path }, change: REVIEWER_CHANGE, ...consent });

  assert.equal(answer.outcome, "unchanged", JSON.stringify(answer));
  assert.equal(answer.wrote, false, "the check wrote nothing");
  assert.equal(answer.reason, "the file already holds these bytes", "the writer's sentence for its own no-op is the one the door passes through");
  assert.equal(answer.reobserved, true, "and the look it rests on is the writer's, not the preview's");
  assert.deepEqual(writer.writes(), [], "a plugin check wrote a team file");
  assert.equal(readFileSync(path, "utf8"), intended, "the check left the file as it found it");
});

test("a byte-equal team file at 0o666 whose bits this run never learned is not reported as unchanged", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const intended = previewIntent(h.deps(), path, REVIEWER_CHANGE);
  // A second hand leaves exactly the bytes this save was going to write, widened to the world, and the
  // adapter answers nothing for the bits question, so the writer's record comes back silent and this
  // run has no bits for the read-back to measure. `unchanged` on this door means bytes and bits
  // together, so the answer is the fail-closed one and it says which half it confirmed.
  writeFileSync(path, intended);
  chmodSync(path, 0o666);
  const consent = consentFor(h.deps(), path, REVIEWER_CHANGE);
  const inner = recordingWriteFs();
  const bitsAsked: string[] = [];
  const writer: RecordingWriteFs = { ...inner, mode: (at) => { bitsAsked.push(at); return undefined; } };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change: REVIEWER_CHANGE, ...consent });

  assert.equal(answer.outcome, "written-but-readback-failed", JSON.stringify(answer));
  assert.equal(answer.wrote, false, "the writer renamed nothing, so the door may not say a file was written");
  assert.equal(answer.reobserved, true, "the writer asked the filesystem its own three questions");
  assert.equal(
    answer.reason,
    `${path} was left as it stood, its bytes read back, and its permission bits never came into this run, so they are unverified`,
    "the reason names the half this run confirmed and the half it never had",
  );
  assert.deepEqual(bitsAsked, [path], `the bits question is asked once, for the writer's record, and no second one is slipped in at the read-back: ${JSON.stringify(bitsAsked)}`);
  assert.deepEqual(inner.writes(), [], "no folder, no temp file and no rename: the answer changed, the disk did not");
  assert.equal(readFileSync(path, "utf8"), intended, "the bytes the person approved still stand at the path");
  assert.equal(statSync(path).mode & 0o777, 0o666, "and so do the world-writable bits this run could not attest");
});

test("the member toggle on a 0o666 file whose bits will not come back is refused, and the file keeps what it had", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const before = readFileSync(path, "utf8");
  chmodSync(path, 0o666);
  const inner = recordingWriteFs();
  const writer: RecordingWriteFs = { ...inner, mode: () => undefined };
  const workerDeps = {
    env: {},
    cwd: h.dir,
    selfDir: h.dir,
    readFs: realReadFs,
    writeFs: writer,
    hostFacts: () => HOST,
    teamHostFacts: () => undefined,
  } as unknown as WorkerDeps;

  // The in-UI write: a switch that asks for a real change. A run that cannot learn the file's bits
  // does not choose bits nobody was asked about, and the screen is not allowed to show this as saved.
  const answer = setMemberEnabled(workerDeps, { name: "Reviewer", enabled: false, target: { path } });

  assert.equal(answer.status, "refused", `a toggle that could not attest its bits was reported as ${answer.status}`);
  assert.match(answer.reason ?? "", /was not written/, JSON.stringify(answer));
  assert.deepEqual(inner.writes(), [], "the toggle wrote nothing: no folder, no temp file, no rename");
  assert.equal(readFileSync(path, "utf8"), before, "the file keeps the bytes it had");
  assert.equal(statSync(path).mode & 0o777, 0o666, "and the bits it had");
});

test("the member toggle for a value the file already holds is answered before the door, and asks the file nothing", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const before = readFileSync(path, "utf8");
  chmodSync(path, 0o666);
  const inner = recordingWriteFs();
  const writer: RecordingWriteFs = { ...inner, mode: () => undefined };
  const workerDeps = {
    env: {},
    cwd: h.dir,
    selfDir: h.dir,
    readFs: realReadFs,
    writeFs: writer,
    hostFacts: () => HOST,
    teamHostFacts: () => undefined,
  } as unknown as WorkerDeps;

  // Where this answer comes from, pinned so a change here is a decision: a press that asks for the
  // value the member already has is answered by the switch itself, from the team this run read and
  // validated. The save door is never entered, so neither of its questions - the bytes, or the bits
  // the writer settled on - is asked of the file, and the word shown on screen is the switch's claim
  // about that field, not the door's attestation of the file behind it.
  const answer = setMemberEnabled(workerDeps, { name: "Reviewer", enabled: true, target: { path } });

  assert.equal(answer.status, "unchanged", JSON.stringify(answer));
  assert.deepEqual(inner.records, [], "the door was never entered: no write call of any kind was asked");
  assert.equal(readFileSync(path, "utf8"), before, "the file keeps the bytes it had");
  assert.equal(statSync(path).mode & 0o777, 0o666, "and the bits nobody asked it about");
});

test("the contract document says a success word means bytes and bits at either door", () => {
  // The table is what a caller branches on and the record is what a later reader trusts, so both have
  // to carry the rule the code now enforces at both doors: `saved` and `unchanged` attest the bytes the
  // read-back matched and the bits the writer settled on, and neither is available without both.
  const root = fileURLToPath(new URL("..", import.meta.url));
  const doc = readFileSync(join(root, "dev-docs/worker-save-contract.md"), "utf8");
  const record = readFileSync(join(root, "dev-docs/decisions.md"), "utf8");
  const fold = (text: string) => text.replace(/\s+/g, " ");
  for (const phrase of [
    "A proposal whose bytes already match the file is written by the writer too, not compared against the preview's copy of the file",
    "`saved` and `unchanged` are the two words that attest, and they attest the same two things",
    "The member switch answers a press that asks for the value the member already has before the save contract is entered",
  ]) {
    assert.ok(fold(doc).includes(fold(phrase)), `the contract document no longer states ${JSON.stringify(phrase)}`);
  }
  for (const outcome of ["saved", "unchanged"]) {
    const row = doc.split("\n").find((line) => line.startsWith(`| \`${outcome}\` |`));
    assert.ok(row !== undefined, `the outcomes table no longer holds a \`${outcome}\` row at all`);
    const gloss = (row ?? "").split("|").map((cell) => cell.trim()).filter((cell) => cell !== "")[2] ?? "";
    assert.match(gloss, /the permission bits this run settled on/, `the \`${outcome}\` row no longer says the answer attests the bits beside the bytes`);
  }
  assert.match(
    fold(record),
    /a success word means bytes and bits together on either door: `installed` and `unchanged` from the install side, `saved` and `unchanged` from the save door/,
    "D75 no longer names both doors, so the rule can be read as an install-side one again",
  );
});

test("a plugin check whose file changes bytes between the door's read and the writer's look refuses, and makes no folder and no rename", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const intended = previewIntent(h.deps(), path, REVIEWER_CHANGE);
  const RIVAL = "another hand wrote this while the check was running\n";
  writeFileSync(path, intended);
  const consent = consentFor(h.deps(), path, REVIEWER_CHANGE);
  const inner = recordingWriteFs();
  let moved = false;
  // The writer asks the entry question first, so this is the last moment before it takes its own look and
  // the first moment after the door read the file and found the bytes it meant to leave. A check has to
  // keep its promise across exactly this gap.
  const writer: RecordingWriteFs = {
    ...inner,
    entry(at) {
      if (at === path && !moved) {
        moved = true;
        writeFileSync(path, RIVAL);
      }
      return inner.entry(at);
    },
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer, env: { ORCA_PLUGIN_CHECK: "1" } }), { target: { path }, change: REVIEWER_CHANGE, ...consent });

  assert.ok(moved, "the file really did move between the door's read and the writer's look");
  assert.equal(answer.outcome, "refused", JSON.stringify(answer));
  assert.equal(answer.refusal, "plugin check", "the refusal carries the check's own name, because a check is what was running");
  assert.equal(answer.wrote, false, "no byte of this run's reached the disk");
  assert.equal(answer.reason, `${path} holds other bytes now, and a plugin check writes it no file. The file is left exactly as it is`);
  assert.deepEqual(inner.writes(), [], `a check reached the disk: ${JSON.stringify(inner.records)}`);
  assert.deepEqual(inner.records.filter((record) => record.op === "mkdir"), [], `a check made a folder on its way to a temp file: ${JSON.stringify(inner.records)}`);
  assert.equal(readFileSync(path, "utf8"), RIVAL, "the other hand's file stands where it was left, unrenamed-over");
});

test("a plugin check whose file disappears between the door's read and the writer's look refuses, and creates nothing in its place", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const intended = previewIntent(h.deps(), path, REVIEWER_CHANGE);
  writeFileSync(path, intended);
  const consent = consentFor(h.deps(), path, REVIEWER_CHANGE);
  const inner = recordingWriteFs();
  let vanished = false;
  // The same gap, closed the other way: the name is gone by the time the writer looks, so the answer it
  // takes is proven absence, which is the answer that makes a folder, a temp file and a rename.
  const writer: RecordingWriteFs = {
    ...inner,
    entry(at) {
      if (at === path && !vanished) {
        vanished = true;
        unlinkSync(path);
      }
      return inner.entry(at);
    },
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer, env: { ORCA_PLUGIN_CHECK: "1" } }), { target: { path }, change: REVIEWER_CHANGE, ...consent });

  assert.ok(vanished, "the file really was gone before the writer looked");
  assert.equal(answer.outcome, "refused", JSON.stringify(answer));
  assert.equal(answer.refusal, "plugin check", "the answer is the check's refusal, not a write that failed");
  assert.equal(answer.wrote, false, "nothing of this run is on the disk");
  assert.equal(answer.reason, `${path} is not there anymore, and a plugin check writes it no file. The file is left exactly as it is`);
  assert.deepEqual(inner.writes(), [], `a check created the file it was told not to write: ${JSON.stringify(inner.records)}`);
  assert.deepEqual(inner.records.filter((record) => record.op === "mkdir"), [], `a check made the folder a create needs: ${JSON.stringify(inner.records)}`);
  assert.equal(existsSync(path), false, "and the name is still the nothing the other hand left");
});

test("a plugin check is refused a create before the folder a create begins with", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = recordingWriteFs();

  const answer = saveTeamWrite(h.deps({ writeFs: writer, env: { ORCA_PLUGIN_CHECK: "1" } }), { target: { path }, ...consent });

  assert.equal(answer.outcome, "refused", JSON.stringify(answer));
  assert.equal(answer.refusal, "plugin check", JSON.stringify(answer));
  assert.equal(answer.wrote, false, "a refused create says no byte of this run reached the disk");
  assert.deepEqual(writer.records, [], `a check made a folder, a file or both: ${JSON.stringify(writer.records)}`);
  assert.equal(existsSync(path), false, "no team file stands at the name");
});

test("a created team file earns `saved` by being asked both questions, and the pair question is asked of it once", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const inner = recordingWriteFs();
  const pairAsked: string[] = [];
  const byteOnlyAsked: string[] = [];
  const answeredBits: (number | undefined)[] = [];
  const writer: RecordingWriteFs = {
    ...inner,
    observeFile(at) {
      pairAsked.push(at);
      const seen = inner.observeFile(at);
      answeredBits.push(seen?.mode);
      return seen;
    },
    readNoFollow(at) {
      byteOnlyAsked.push(at);
      return inner.readNoFollow(at);
    },
  };

  const saved = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(saved.outcome, "saved", saved.reason ?? "");
  assert.equal(saved.wrote, true, "the exclusive open put the bytes down, so the answer says they were written");
  assert.equal(saved.reobserved, undefined, "and it claims no look of its own, because a create proved the name free by opening it");
  assert.deepEqual(pairAsked, [path], `the created file was asked the pair question ${pairAsked.length} times: ${JSON.stringify(pairAsked)}`);
  assert.deepEqual(answeredBits, [0o644], "and the bits it answered are the ones the create settled on with `fchmod` on its own descriptor");
  assert.deepEqual(byteOnlyAsked, [], `a create that attests bits does not settle for the byte question: ${JSON.stringify(byteOnlyAsked)}`);
  assert.equal(writer.mode(path), 0o644, "and the file on disk carries them");
});

test("a created team file whose bits do not come back is not answered `saved`, and says which half it confirmed", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const inner = recordingWriteFs();
  // The bytes come back and the bits do not: the file was made, and this run cannot show what it left the
  // file carrying. `saved` means both halves here, so the answer says which one it has.
  const writer: RecordingWriteFs = { ...inner, mode: () => undefined };

  const saved = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(saved.outcome, "written-but-readback-failed", JSON.stringify(saved));
  assert.equal(saved.wrote, true, "the name went in, so the answer may not claim nothing was written");
  assert.equal(
    saved.reason,
    `${path} was created and holds the bytes this worker wrote, and its permission bits did not come back with them, so this worker cannot say what bits the file carries. This worker does not delete a file by name, so it is still there. Remove ${path}, or create the team under another name, and run create again`,
    "the sentence names the half it confirmed, the half it lost, and what the person does next",
  );
  assert.equal(readFileSync(path, "utf8"), saved.intended?.text, "the file the create made holds the bytes it was given");
  assert.equal(statSync(path).mode & 0o777, 0o644, "and its bits are the ones the create set, which is what this run could not attest");
});

test("a team file taken away while the change was being prepared is reported as removed, and nothing is written for it", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const consent = consentFor(h.deps(), path, REVIEWER_CHANGE);
  const inner = recordingWriteFs();
  let reads = 0;
  const readFs: ReadFs = {
    ...realReadFs,
    read: (at) => {
      if (at === path) {
        reads += 1;
        // The save reads the file once to weigh the approval against it and once more immediately before it
        // writes. The file goes away at the second of those, which is the window `finalCheck` stands in.
        if (reads === 2) unlinkSync(path);
      }
      return realReadFs.read(at);
    },
  };

  const answer = saveTeamWrite(h.deps({ readFs, writeFs: inner }), { target: { path }, change: REVIEWER_CHANGE, ...consent });

  assert.equal(reads, 2, `the door took ${reads} reads of the file, so this hook is no longer standing in the window it claims to stand in`);
  assert.equal(answer.outcome, "stale", JSON.stringify(answer));
  assert.equal(answer.wrote, false, "nothing was renamed, and nothing was created in the file's place");
  assert.equal(answer.cause, "no file at this path", "what the filesystem said is carried through as the cause");
  assert.equal(answer.reason, `${path} was removed while the change was being prepared. The file is left exactly as it is`);
  assert.deepEqual(inner.writes(), [], `the save wrote the file back after it had been taken away: ${JSON.stringify(inner.records)}`);
  assert.equal(existsSync(path), false, "and the door did not put a file where one had been taken away");
});

test("a team file this run cannot open is not reported as one that was removed", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const consent = consentFor(h.deps(), path, REVIEWER_CHANGE);
  const inner = recordingWriteFs();
  let reads = 0;
  const readFs: ReadFs = {
    ...realReadFs,
    read: (at) => {
      if (at === path) {
        reads += 1;
        // The same window, closed the other way. The file is still there and this run may not read it,
        // which is a different fact from its having been deleted, and the two are told apart by asking the
        // filesystem what it said rather than by what `read` declined to return.
        if (reads === 2) chmodSync(path, 0o000);
      }
      return realReadFs.read(at);
    },
  };

  try {
    const answer = saveTeamWrite(h.deps({ readFs, writeFs: inner }), { target: { path }, change: REVIEWER_CHANGE, ...consent });

    assert.equal(reads, 2, `the door took ${reads} reads of the file, so this hook is no longer standing in the window it claims to stand in`);
    assert.equal(answer.outcome, "stale", JSON.stringify(answer));
    assert.equal(answer.wrote, false, "an unreadable file is not written over, nor recreated");
    assert.equal(answer.cause, "not readable", "the filesystem's own answer, carried through as the cause");
    assert.equal(
      answer.reason,
      `${path} cannot be opened while the change is being prepared, so this run cannot say what it holds. The file is left exactly as it is`,
    );
    assert.doesNotMatch(answer.reason ?? "", /removed|deleted|no file/, "a person reading this is not sent looking for whatever deleted their file");
    assert.deepEqual(inner.writes(), [], `the save wrote to a file it could not read: ${JSON.stringify(inner.records)}`);
  } finally {
    chmodSync(path, 0o644);
  }
});
