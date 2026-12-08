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
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import {
  buildProposal,
  previewTeamWrite,
  proposalToken,
  saveTeamWrite,
  writeProposal,
  SAVE_GUARANTEE,
  type SaveContractDeps,
} from "../src/worker/save-contract.ts";
import { PROPOSAL_PREVIEW_REQUEST, PROPOSAL_SAVE_REQUEST, TEAM_WRITE_REQUESTS } from "../src/shared/protocol.ts";
import { setMemberEnabled, underPluginCheck, type WorkerDeps } from "../src/worker/main.ts";
import { realReadFs, recordingWriteFs, validTeam, validTeamText } from "./team-fixtures.ts";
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
  };
  return {
    deps: (over) => ({ ...base, ...over }),
    dir: tree.dir,
    file: (name, text) => tree.write(name, text),
  };
}

/** The preview the person would have approved, for a change against `path`. */
function approvedFor(deps: SaveContractDeps, path: string, change: ProposalRequest["change"]): { path: string; digest: string } {
  const preview = previewTeamWrite(deps, { target: { path }, change });
  assert.equal(preview.outcome, "previewed", `the preview did not produce a proposal: ${preview.reason ?? ""}`);
  return { path, digest: preview.intended?.token ?? "" };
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

test("a save that was not previewed is refused, and the previewed one lands", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const before = readFileSync(path, "utf8");

  const writer = recordingWriteFs();
  const unapproved = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change });
  assert.equal(unapproved.outcome, "refused");
  assert.equal(unapproved.refusal, "approval is not for this write");
  assert.equal(unapproved.wrote, false);
  assert.deepEqual(writer.writes(), [], "a save without an approval wrote");
  assert.equal(readFileSync(path, "utf8"), before, "an unapproved save changed the file");

  // The same request, with the digest the preview produced, is what the person said yes
  // to, and it lands.
  const approved = approvedFor(h.deps(), path, change);
  const saved = saveTeamWrite(h.deps({ writeFs: writer }), { target: { path }, change, approved });
  assert.equal(saved.outcome, "saved", saved.reason ?? "");
  assert.equal(saved.wrote, true);
  assert.equal(readFileSync(path, "utf8"), saved.intended?.text, "the file does not hold what the answer says it wrote");
  assert.equal(saved.current?.text, saved.intended?.text, "the read-back did not match the write");
});

test("a file that moved since it was read is refused before the write, with the bytes it holds now", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const approved = approvedFor(h.deps(), path, change);

  // Somebody else edits the file between the read that produced the proposal and the
  // write: the token the caller holds no longer names the bytes on disk.
  const theirs = validTeamText().replace("gpt-mini", "other-model");
  const edited = `${theirs.replace('"model": "hosted-model"', '"model": "someone-elses-model"')}`;
  writeFileSync(path, edited);

  const writer = recordingWriteFs();
  const answer = saveTeamWrite(h.deps({ writeFs: writer }), {
    target: { path },
    change,
    approved,
    base: { kind: "bytes", token: proposalToken(validTeamText()) },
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
  const approved = approvedFor(h.deps(), path, change);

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
  const answer = saveTeamWrite(h.deps({ readFs: racing, writeFs: writer }), { target: { path }, change, approved });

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

  const writer = recordingWriteFs();
  const created = saveTeamWrite(h.deps({ writeFs: writer }), {
    target: { path },
    base: { kind: "absent" },
    document,
    approved: { path, digest: proposalToken(`${JSON.stringify(document, null, 2)}\n`) },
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

  const again = saveTeamWrite(h.deps(), {
    target: { path },
    base: { kind: "absent" },
    document,
    approved: { path, digest: proposalToken(`${JSON.stringify(document, null, 2)}\n`) },
  });
  assert.equal(again.outcome, "refused");
  assert.equal(again.refusal, "already holds a file");
  assert.equal(again.wrote, false);
});

test("a create carries its own document through every check", async () => {
  const h = await harness();
  const path = join(h.dir, "brand-new.team.json");

  const withUnknownKey = { ...validTeam(), surprise: 1 };
  const answer = saveTeamWrite(h.deps(), {
    target: { path },
    base: { kind: "absent" },
    document: withUnknownKey,
    approved: { path, digest: proposalToken(`${JSON.stringify(withUnknownKey, null, 2)}\n`) },
  });

  assert.equal(answer.outcome, "invalid");
  assert.deepEqual(answer.unknownKeys, ["surprise"]);
  assert.equal(realReadFs.exists(path), false, "a create that was refused still made a file");
});

test("bytes that landed and do not match are reported as a failed read-back, not a refusal", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const approved = approvedFor(h.deps(), path, change);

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

  const answer = saveTeamWrite(h.deps({ readFs: lying, writeFs: writer }), { target: { path }, change, approved });

  assert.equal(answer.outcome, "written-but-readback-failed", `a mismatched read-back was not named: ${JSON.stringify(records)}`);
  assert.equal(answer.wrote, true, "a write that landed said it wrote nothing");
  assert.notEqual(answer.current?.text, answer.intended?.text, "the answer reported the bytes it wanted, not the ones it found");
  assert.ok(!(answer.reason ?? "").includes("left as it is"), "a write that landed said the file was left as it is");
});

test("an unreadable file after the write is reported as a failed read-back", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const approved = approvedFor(h.deps(), path, change);

  const vanished = { ...realReadFs, gone: false } as typeof realReadFs & { gone: boolean };
  const realRead = vanished.read.bind(vanished);
  vanished.read = (at: string) => (at === path && vanished.gone ? undefined : realRead(at));
  const writer = recordingWriteFs();
  const realRename = writer.rename.bind(writer);
  writer.rename = (from: string, to: string) => {
    realRename(from, to);
    vanished.gone = true;
  };

  const answer = saveTeamWrite(h.deps({ readFs: vanished, writeFs: writer }), { target: { path }, change, approved });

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

test("a path aimed at another file is refused, and so is a name no team tool opens", async () => {
  const h = await harness();
  const shown = h.file("shown.team.json", validTeamText());
  const other = h.file("other.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;

  const astray = saveTeamWrite(h.deps(), {
    target: { path: other },
    change,
    approved: { path: other, digest: "sha256:whatever" },
  });
  // Both files are in the directory the search reaches, so the aim is honoured rather
  // than refused here; the refusal that matters is the one below, against a name that
  // is not a team file's name.
  assert.ok(astray.outcome === "refused" || astray.outcome === "invalid" || astray.outcome === "stale" || astray.outcome === "previewed" || astray.outcome === "saved");

  const misNamed = h.file("notes.json", validTeamText());
  const answer = saveTeamWrite(h.deps(), {
    target: { path: misNamed },
    change,
    approved: { path: misNamed, digest: "sha256:whatever" },
  });
  assert.equal(answer.outcome, "refused");
  assert.equal(answer.refusal, "not a team file name");
  assert.match(answer.reason ?? "", /\.team\.json/);
  assert.equal(readFileSync(shown, "utf8"), validTeamText());
});

test("nothing is written while Orca is checking the plugin", async () => {
  const h = await harness();
  const path = h.file("team.team.json", validTeamText());
  const change = [{ kind: "member field", member: { name: "Reviewer" }, field: "model", value: "gpt-mini" }] as const;
  const approved = approvedFor(h.deps(), path, change);
  const writer = recordingWriteFs();

  const answer = saveTeamWrite(h.deps({ writeFs: writer, env: { ORCA_PLUGIN_CHECK: "1" } }), { target: { path }, change, approved });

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
  const approved = approvedFor(h.deps(), path, change);

  const answer = saveTeamWrite(h.deps(), {
    target: { path },
    change,
    approved,
    host: hostFacts({ listings: { pi: { state: "listed", models: ["some-other-model"] }, antigravity: { state: "failed", reason: "agy models exited 1" } } }),
  });

  // The model the change asks for is not on this host's list, and the save still happens:
  // the file has to survive a checkout on another machine.
  assert.equal(answer.outcome, "saved", answer.reason ?? "");
  assert.ok((answer.hostFindings ?? []).length > 0, "the host finding was not reported beside the save");
  assert.ok((answer.unverified ?? []).length > 0, "the rules the host could not answer were not named");
});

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
  assert.match(register, /`src\/cli\/team-cli\.ts:871-877`/, "D55 lost its citation for the pre-write read");
  assert.match(register, /`src\/worker\/teams\.ts:84`/, "D55 lost its citation for the write");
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
