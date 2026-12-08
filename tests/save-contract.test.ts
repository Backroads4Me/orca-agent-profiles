// The save contract: what a write refuses, what it reports, and what it leaves behind.
//
// These tests are the contract in `docs/worker-save-contract.md` read as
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
import { existsSync, linkSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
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
import { faultedCreateFs, realReadFs, recordingWriteFs, validTeam, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";
import type { FileIdentity } from "../src/worker/fs-writer.ts";
import { mockOrca } from "./worker-host.ts";
import type { ProposalRequest } from "../src/worker/save-contract.ts";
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
  const lying = { ...realReadFs, isCorrupt: false } as typeof realReadFs & { isCorrupt: boolean };
  const realRead = lying.read.bind(lying);
  lying.read = (at: string) => {
    const value = realRead(at);
    if (at === path && lying.isCorrupt) return value === undefined ? value : `${value}\n`;
    return value;
  };
  const writer = recordingWriteFs();
  const records = writer.records;
  const realRename = writer.rename.bind(writer);
  writer.rename = (from: string, to: string) => {
    realRename(from, to);
    lying.isCorrupt = true;
  };

  const answer = saveTeamWrite(h.deps({ readFs: lying, writeFs: writer }), { target: { path }, change, ...consent });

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

  const vanished = { ...realReadFs, gone: false } as typeof realReadFs & { gone: boolean };
  const realRead = vanished.read.bind(vanished);
  vanished.read = (at: string) => (at === path && vanished.gone ? undefined : realRead(at));
  const writer = recordingWriteFs();
  const realRename = writer.rename.bind(writer);
  writer.rename = (from: string, to: string) => {
    realRename(from, to);
    vanished.gone = true;
  };

  const answer = saveTeamWrite(h.deps({ readFs: vanished, writeFs: writer }), { target: { path }, change, ...consent });

  assert.equal(answer.outcome, "written-but-readback-failed");
  assert.equal(answer.wrote, true);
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

  const answer = saveTeamWrite(h.deps(), {
    target: { path },
    change,
    ...consent,
    host: hostFacts({ listings: { pi: { state: "listed", models: ["some-other-model"] }, antigravity: { state: "failed", reason: "agy models exited 1" } } }),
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
  "docs/lead-agent-prompt.md",
  "docs/recovery-build-plan.md",
  "docs/worker-save-contract.md",
  "src/worker/save-contract.ts",
  "tests/save-contract.test.ts",
];

/** The tracked-looking text files under the named directories, plus the repository's own markdown. */
function textFilesUnder(root: string, dirs: readonly string[]): string[] {
  const found: string[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.(?:ts|tsx|md)$/.test(entry.name)) found.push(path);
    }
  };
  for (const dir of dirs) walk(dir);
  for (const entry of readdirSync(root)) {
    if (entry.endsWith(".md")) found.push(entry);
  }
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
    ["docs/recovery-build-plan.md", "the Phase 3 acceptance line"],
    ["docs/worker-save-contract.md", "the guarantee a caller prints"],
    ["docs/lead-agent-prompt.md", "the acceptance line for the shared worker path"],
  ];
  for (const [file, what] of records) {
    assert.ok(
      readFileSync(join(root, file), "utf8").includes(SAVE_GUARANTEE),
      `${file} no longer carries the owner's sentence, ${what}, character for character`,
    );
  }

  // And nothing else carries it. Read out of the tree rather than taken on trust, so the number
  // of records is something this suite knows instead of something the documentation hopes.
  const carriers = textFilesUnder(root, ["docs", "src", "tests"])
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
  const register = readFileSync(join(root, "docs/decisions.md"), "utf8");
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
 * claim, and a phrase copied out of the code inside the cited range. The claim is located first
 * and the citation is taken from what follows it, so a phrase that merely happens to live near a
 * number cannot satisfy an entry, and neither can a number that drifted away from its symbol.
 */
type CitedClaim = {
  /** The register's words for the claim, ending where its citation begins. */
  readonly claim: string;
  /** The citation exactly as the register prints it. */
  readonly citation: string;
  readonly file: string;
  readonly from: number;
  readonly to: number;
  /** A phrase copied out of the code at that range, not a paraphrase of it. */
  readonly holds: string;
};

const D55_CITED_CLAIMS: readonly CitedClaim[] = [
  { claim: "stops at `dryRunStop` (", citation: "`src/cli/team-cli.ts:786-789`", file: "src/cli/team-cli.ts", from: 786, to: 789, holds: "nothing was written; re-run with --yes" },
  { claim: "stops at `dryRunStop` (`src/cli/team-cli.ts:786-789`, reached at ", citation: "`:1036`", file: "src/cli/team-cli.ts", from: 1036, to: 1036, holds: "dryRunStop(deps, path)" },
  { claim: "reached at `:1036` and ", citation: "`:1103`", file: "src/cli/team-cli.ts", from: 1103, to: 1103, holds: "dryRunStop(deps, path)" },
  { claim: "refused with or without `--yes` (", citation: "`:1079-1086`", file: "src/cli/team-cli.ts", from: 1079, to: 1086, holds: 'gateIssues(answer, "save")' },
  { claim: "refused with or without `--yes` (`:1079-1086` and ", citation: "`:1020-1025`", file: "src/cli/team-cli.ts", from: 1020, to: 1025, holds: 'gateIssues(answer, "save")' },
  { claim: "compares those bytes with the bytes it read at the start of the run (", citation: "`src/cli/team-cli.ts:1108-1114`", file: "src/cli/team-cli.ts", from: 1108, to: 1114, holds: "changed since it was read" },
  { claim: "The write itself is `saveTeamFile` (", citation: "`src/worker/teams.ts:115-118`", file: "src/worker/teams.ts", from: 115, to: 118, holds: "export function saveTeamFile" },
  { claim: "`create` writes with `createTeamFile` (", citation: "`src/worker/teams.ts:137-139`", file: "src/worker/teams.ts", from: 137, to: 139, holds: "export function createTeamFile" },
  { claim: "`validate` gathers them only when `--host` is given (", citation: "`:889-893`", file: "src/cli/team-cli.ts", from: 889, to: 893, holds: "if (command.host)" },
  { claim: "does a host-layer issue join `blocking` (", citation: "`:894`", file: "src/cli/team-cli.ts", from: 894, to: 894, holds: 'layer === "host"' },
  { claim: "a write is gated by the structure layer alone (`gateIssues` at `gate: \"save\"`, ", citation: "`src/shared/schema.ts:539-542`", file: "src/shared/schema.ts", from: 539, to: 542, holds: 'gate === "save"' },
  { claim: "scanned for definite private locators before any write (", citation: "`src/cli/team-cli.ts:723-738`", file: "src/cli/team-cli.ts", from: 723, to: 738, holds: 'tier === "definite"' },
  { claim: "(`src/cli/team-cli.ts:723-738`, called at ", citation: "`:1026`", file: "src/cli/team-cli.ts", from: 1026, to: 1026, holds: "scanProposal(built.proposed" },
  { claim: "called at `:1026` and ", citation: "`:1088`", file: "src/cli/team-cli.ts", from: 1088, to: 1088, holds: "scanProposal(edit.proposed" },
  { claim: "`targetOf` calls `resolveTeamTarget` (", citation: "`src/cli/team-cli.ts:678-681`", file: "src/cli/team-cli.ts", from: 678, to: 681, holds: "resolveTeamTarget(" },
  { claim: "(`src/cli/team-cli.ts:678-681`, ", citation: "`src/shared/team-target.ts:351-400`", file: "src/shared/team-target.ts", from: 351, to: 400, holds: "unlistable" },
];

/** D53's one citation. Its claim is about the hand-back, so the range is the hand-back. */
const D53_CITED_CLAIMS: readonly CitedClaim[] = [
  { claim: "returns not-ok with `${path}: ${message}` naming the key (", citation: "`src/worker/teams.ts:91-94`", file: "src/worker/teams.ts", from: 91, to: 94, holds: 'kind: "refused"' },
];

/** One decision's entry, from its heading to the next. */
function registerBlock(register: string, marker: string): string {
  const start = register.indexOf(marker);
  assert.ok(start >= 0, `${marker}is missing from the register`);
  const next = register.indexOf("\n**D", start + marker.length);
  return register.slice(start, next === -1 ? register.length : next);
}

const CITATION_PATTERN = /`[^`\n]*:\d+(?:-\d+)?`/;

test("every citation in D55 and D53 points at the code its own claim describes", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const register = readFileSync(join(root, "docs/decisions.md"), "utf8");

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

      const lines = readFileSync(join(root, cite.file), "utf8").split("\n");
      assert.ok(cite.from >= 1 && cite.from <= cite.to, `${cite.file}:${String(cite.from)}-${String(cite.to)} is not a range`);
      assert.ok(cite.to <= lines.length, `${cite.file}:${String(cite.from)}-${String(cite.to)} runs past the end of the file`);
      assert.ok(
        lines.slice(cite.from - 1, cite.to).join("\n").includes(cite.holds),
        `${cite.file}:${String(cite.from)}-${String(cite.to)} does not hold ${JSON.stringify(cite.holds)}. The citation points elsewhere, so the register was copied rather than read.`,
      );
    }
  }
});

test("the contract document states the credential a save is bound to", () => {
  // The document is what the UI slice builds against, so the credential has to appear in
  // it under the names the code uses. A document that still described `base` as an
  // optional digest would teach a caller the exact shape the worker now refuses.
  const doc = readFileSync(join(fileURLToPath(new URL("..", import.meta.url)), "docs/worker-save-contract.md"), "utf8");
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
 * that preview or agreed to the write. `docs/worker-save-contract.md` states this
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

test("a create that wrote part of the file and then failed says what is there and removes nothing", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = faultedCreateFs(path, { at: "write", keep: "partial", message: "No space left on device", code: "ENOSPC" });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  const left = writer.read(path);
  const leftText = realReadFs.read(path);
  assert.ok(left !== undefined, "the create left nothing on the disk, so this test is not measuring a partial write");
  assert.equal(answer.outcome, "written-but-unfinished", `a create that put bytes on the disk was not named for it: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, true, "bytes reached the target and the answer said nothing was written");
  assert.ok(
    left.length < new TextEncoder().encode(answer.intended?.text ?? "").length,
    "the file on disk is not the partial one the answer should be describing",
  );
  assert.equal(answer.current?.text, leftText, "the answer did not report the bytes actually standing at the path");
  assert.doesNotMatch(
    answer.reason ?? "",
    /left exactly as it is|already holds a file|nothing was written/,
    `the answer described an untouched file that existed before: ${answer.reason ?? ""}`,
  );
  // The identity is the writer's own, so this is the one case a delete could have been argued
  // for. It is still not made one: a name can be unlinked and the inode handed to a new file, so
  // the best observation available is not proof, and the answer's job is to hand the decision to
  // the person holding the path.
  assert.ok(
    !writer.records.some((record) => record.op === "remove"),
    "the worker deleted a file at the target, which is the one thing a create may never do",
  );
  assert.match(
    answer.reason ?? "",
    /it is still the file this worker opened/,
    `the answer did not say what the identity shows about the file in the way: ${answer.reason ?? ""}`,
  );
  // The person has never seen this source, so the sentence has to carry the way out.
  const said = answer.reason ?? "";
  assert.ok(
    said.includes(`Remove ${path}, or create the team under another name`),
    `the refusal named the problem and left the person to work out the fix: ${said}`,
  );
});

test("a create that landed every byte and then failed leaves the complete file and says it wrote", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = faultedCreateFs(path, { at: "write", keep: "all", message: "fsync failed", code: "EIO" });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.outcome, "written-but-unfinished", `a create that landed and failed was not named for it: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, true, "the bytes reached the path, so the answer may not claim nothing was written");
  assert.equal(realReadFs.read(path), answer.intended?.text, "the file this create wrote was removed from under the person");
  assert.ok(
    !writer.records.some((record) => record.op === "remove" && record.path === path),
    `the create removed the file at the target: ${JSON.stringify(writer.records)}`,
  );
  assert.match(
    answer.reason ?? "",
    /holds exactly the bytes this worker was going to write/,
    `the answer did not say the complete file is on the disk: ${answer.reason ?? ""}`,
  );
  assert.doesNotMatch(
    answer.reason ?? "",
    /left exactly as it is|already holds a file|was removed, so nothing stands/,
    `the answer described a pre-existing file, or a cleanup that did not happen: ${answer.reason ?? ""}`,
  );
  assert.match(answer.reason ?? "", /permission bits were never set/, `the answer hid that the file is private to its owner: ${answer.reason ?? ""}`);
});

test("a create leaves a file someone else put at the path, even when it holds the exact bytes", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const sibling = join(h.dir, "someone-elses-copy.txt");
  // The Reviewer's first replacement: this create's write fails, and before the answer is
  // written a different file - a different file, not a different name for the same one - stands
  // at the path holding the complete bytes this create was writing. Byte equality proves content,
  // not that the pathname still names this create's file.
  const writer = faultedCreateFs(path, {
    at: "write",
    keep: "partial",
    message: "No space left on device",
    code: "ENOSPC",
    after: (at, intended) => {
      unlinkSync(at);
      writeFileSync(sibling, intended);
      linkSync(sibling, at);
      unlinkSync(sibling);
    },
  });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.wrote, true, "bytes reached the path and the answer said nothing was written");
  assert.ok(existsSync(path), "the create removed a file it did not make, which is the failure this test exists for");
  assert.equal(realReadFs.read(path), answer.intended?.text, "the file that survived is not the one the other writer left");
  assert.ok(
    !writer.records.some((record) => record.op === "remove" && record.path === path),
    `the create deleted the file at the path: ${JSON.stringify(writer.records)}`,
  );
  assert.doesNotMatch(answer.reason ?? "", /was removed, so nothing stands/, `the answer claimed a cleanup it did not do: ${answer.reason ?? ""}`);
});

test("a create leaves a hard link at the path untouched, and leaves its other name alone too", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const other = join(h.dir, "person-saved-this.txt");
  // The Reviewer's second replacement: the path is a second name for a file that has another
  // name already. Unlinking it would look like cleaning up while quietly taking a person's file
  // out from under them at the only path they know it by.
  const writer = faultedCreateFs(path, {
    at: "write",
    keep: "partial",
    message: "No space left on device",
    code: "ENOSPC",
    after: (at, intended) => {
      unlinkSync(at);
      writeFileSync(other, intended);
      linkSync(other, at);
    },
  });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.wrote, true, "bytes reached the path and the answer said nothing was written");
  assert.ok(existsSync(path), "the create unlinked the hard link standing at the team file's path");
  assert.ok(existsSync(other), "the create reached the file's other name, which it never touched");
  assert.equal(realReadFs.read(other), answer.intended?.text, "the surviving name lost its bytes");
  assert.ok(
    !writer.records.some((record) => record.op === "remove" && (record.path === path || record.path === other)),
    `the create deleted one of the two names: ${JSON.stringify(writer.records)}`,
  );
  assert.match(
    answer.reason ?? "",
    /a file other than the one this worker opened/,
    `the answer did not say the file in the way is not the one the create opened: ${answer.reason ?? ""}`,
  );
});

test("a create whose writer cannot name its file leaves it and says so, with the way out", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  // A writer with nothing to compare against: the file may be this create's own, or a stranger's,
  // and the honest answer is that nobody can say. Leaving it is the only option that is never
  // wrong, and the person has to be told both exits from it.
  const writer: RecordingWriteFs = { ...faultedCreateFs(path, { at: "write", keep: "partial", message: "No space left on device", code: "ENOSPC" }), identityOf: () => undefined };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.wrote, true, "bytes reached the path and the answer said nothing was written");
  assert.ok(existsSync(path), "the create removed a file whose maker it could not name");
  assert.match(
    answer.reason ?? "",
    /cannot tell whether that file is the one it opened/,
    `the answer claimed knowledge the writer could not give it: ${answer.reason ?? ""}`,
  );
  const said = answer.reason ?? "";
  assert.ok(
    said.includes(`Remove ${path}, or create the team under another name`),
    `the refusal named the problem and left the person to work out the fix: ${said}`,
  );
});


test("a create treats a file that has acquired a second name as not its own to remove", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  // A hard link gives the file another name while keeping its device and inode, so identity alone
  // cannot say the file belongs to this call alone. The link count is what says it, and this fake
  // holds that state open instead of hoping the kernel reuses the freed inode in a given run.
  const real = recordingWriteFs();
  let opened: FileIdentity | undefined;
  const writer: RecordingWriteFs = {
    ...real,
    createExclusive(p, bytes, onOpened) {
      opened = real.createExclusive(p, bytes.slice(0, Math.floor(bytes.length / 3)), onOpened);
      writeFileSync(join(h.dir, "person-saved-this.txt"), bytes);
      throw Object.assign(new Error("No space left on device"), { code: "ENOSPC" });
    },
    identityOf: () => (opened === undefined ? undefined : { ...opened, links: 2 }),
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.wrote, true, "bytes reached the path and the answer said nothing was written");
  assert.ok(existsSync(path), "the create removed a file that has another name besides this one");
  assert.match(
    answer.reason ?? "",
    /a file other than the one this worker opened/,
    `the answer called a file with two names the worker's own: ${answer.reason ?? ""}`,
  );
  assert.ok(
    !writer.records.some((record) => record.op === "remove" && record.path === path),
    `the create removed the file at the target: ${JSON.stringify(writer.records)}`,
  );
});

test("a create leaves the file at the path even when its identity says it is the one it opened", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  // The state a device-and-inode check cannot answer: the name is unlinked and the filesystem
  // gives the freed inode to a new file, so device, inode and link count all still match what the
  // exclusive open recorded, while the bytes there are somebody else's and complete. The fake
  // makes that state hold instead of waiting on the kernel to reuse an inode, which is what made
  // "identity plus matching bytes" an unsafe permission to delete on.
  const real = recordingWriteFs();
  let opened: FileIdentity | undefined;
  const writer: RecordingWriteFs = {
    ...real,
    createExclusive(p, bytes, onOpened) {
      opened = real.createExclusive(p, bytes.slice(0, Math.floor(bytes.length / 3)), onOpened);
      unlinkSync(p);
      writeFileSync(p, bytes);
      throw Object.assign(new Error("No space left on device"), { code: "ENOSPC" });
    },
    identityOf: () => opened,
  };

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.wrote, true, "bytes reached the path and the answer said nothing was written");
  assert.ok(existsSync(path), "the worker deleted the file at the path on the strength of an identity that only says which inode is there now");
  assert.equal(realReadFs.read(path), answer.intended?.text, "the surviving file is not the one the other writer left");
  assert.ok(
    !writer.records.some((record) => record.op === "remove" && record.path === path),
    `the worker removed the file at the target: ${JSON.stringify(writer.records)}`,
  );
  assert.doesNotMatch(
    answer.reason ?? "",
    /was removed, so nothing stands/,
    `the answer claimed a cleanup it did not do: ${answer.reason ?? ""}`,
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

test("a create that landed every byte and could not set the mode says the file is there and the bits are not", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");
  const document = validTeam();
  const consent = consentToCreate(h.deps(), path, document);
  const writer = faultedCreateFs(path, { at: "chmod", message: "Operation not permitted", code: "EPERM" });

  const answer = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, ...consent });

  assert.equal(answer.outcome, "written-but-unfinished", `a create that failed after its bytes landed was not named: ${answer.reason ?? ""}`);
  assert.equal(answer.wrote, true);
  assert.equal(realReadFs.read(path), answer.intended?.text, "the complete file the create wrote is not what the test expected to find");
  assert.match(answer.reason ?? "", /permission bits were not set/, `the answer hid the step that failed: ${answer.reason ?? ""}`);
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
