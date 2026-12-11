// Reading a team file as a document: the answer the panel editor opens with.
//
// The editor edits the owner's own bytes, so the request that feeds it hands back the file as
// it stands: the same text in the same order, with the hash the save path compares against
// afterwards. A worker that re-serialised what it read would hand the editor a different file
// than the one on disk, and the first save would rewrite every line the owner never touched.
// So the text is compared to the bytes on disk, never to a fixture formatted the way the
// plugin likes, and a byte-equal answer is proved not to be the canonical rendering.
//
// The half that is not a document is not re-decided here either. Every non-document answer
// carries the team answer for the same input, and these tests ask `teamStatus` what that is
// rather than restating it, so the two requests cannot drift into two readings of one file.
// The reason a person reads is checked for being there, never for its wording.
//
// Nothing here writes, and the request works under `plugin check` too, where a worker may not
// touch the disk at all (D29). Each "wrote nothing" is measured on the injected writer rather
// than inferred (amendment 50).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import {
  TEAM_DOCUMENT_REQUEST,
  TEAM_STATUS_REQUEST,
  type TeamAnswer,
  type TeamDocumentAnswer,
} from "../src/shared/protocol.ts";
import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";
import { teamFileText } from "../src/worker/teams.ts";
import { realReadFs, recordingWriteFs, validTeam, validTeamText, type RecordingWriteFs } from "./team-fixtures.ts";
import { mockOrca } from "./worker-host.ts";

const CHECK_ENVIRONMENTS = ["ORCA_PLUGIN_CHECK", "ORCA_PLUGIN_CHECK_PANELS", "APS_TESTING"] as const;

function depsFor(tree: TempTree, env: Record<string, string>, writeFs: RecordingWriteFs): WorkerDeps {
  return {
    env,
    cwd: tree.dir,
    // A directory of the plugin's own that no test writes into, so the `team.json` beside the
    // running file stays inert and every row answers from the lever that row actually set.
    selfDir: join(tree.dir, "plugin-self"),
    roots: { home: tree.dir, orcaRoot: join(tree.dir, ".orca") },
    readFs: realReadFs,
    writeFs,
    serverBytes: () => new TextEncoder().encode("the server bytes\n"),
    skillBytes: () => new TextEncoder().encode("---\nname: agent-profiles-team\ndescription: How to edit a team.\n---\n\nthe skill text\n"),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the team cli\");\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: tree.dir, hostName: "testbox", userName: "tester", unavailable: [] }),
  };
}

/**
 * A worker answering requests through the handlers it registered, which is the only path a
 * screen takes. The writer it was handed is kept so the test can read what it was asked for.
 */
function openWorker(tree: TempTree, options: { env?: Record<string, string> } = {}): {
  fs: RecordingWriteFs;
  ask<Answer>(name: string, input?: unknown): Promise<Answer>;
} {
  const fs = recordingWriteFs();
  const orca = mockOrca();
  activateWorker(orca.api, depsFor(tree, options.env ?? { ORCA_PLUGIN_CHECK: "1", HOME: tree.dir }, fs));
  return {
    fs,
    async ask<Answer>(name: string, input?: unknown): Promise<Answer> {
      const handler = orca.requests.get(name);
      if (handler === undefined) throw new Error(`the worker registered no handler for ${name}`);
      return (await handler(input)) as Answer;
    },
  };
}

/** The digest the contract promises, worked out here so no test borrows the code under test. */
function sha256(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

/** The text standing at `path`, asked of the real reader, so the answer is held to the disk. */
function textOnDisk(path: string): string | undefined {
  return realReadFs.read(path);
}

/**
 * A team the rules accept, dressed in a formatting no writer would produce: keys in another
 * order, tab indentation, a blank line in front and no newline at the end.
 */
function oddTeamText(): string {
  const team = validTeam();
  const reordered = {
    members: team["members"],
    lead: team["lead"],
    team: team["team"],
    schemaVersion: team["schemaVersion"],
  };
  return `\n${JSON.stringify(reordered, null, "\t")}   `;
}

/** One turn of the event loop: long enough for the activation's install to reach the writer. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** What an unavailable answer owes the person, and the reading the other request gives. */
async function assertUnavailable(
  ask: <Answer>(name: string, input?: unknown) => Promise<Answer>,
  input: unknown,
  teamState: TeamAnswer["state"],
): Promise<void> {
  const answer = await ask<TeamDocumentAnswer>(TEAM_DOCUMENT_REQUEST, input);
  assert.equal(answer.state, "unavailable", `a file that is not a document is refused (${JSON.stringify(answer)})`);
  if (answer.state !== "unavailable") return;
  assert.ok(answer.reason.trim() !== "", "and the refusal says why in a sentence of its own");
  assert.equal(answer.team.state, teamState, "the team answer is the state the file is in");
  assert.deepEqual(
    answer.team,
    await ask<TeamAnswer>(TEAM_STATUS_REQUEST, input),
    "carried with the reading the status request gives for the same input",
  );
}

test("a team file the search finds comes back as its own text, path and hash", async () => {
  const tree = tempTree("agent-profiles-document-");
  try {
    const text = validTeamText();
    const path = tree.write("bound.team.json", text);
    const worker = openWorker(tree);

    assert.deepEqual(await worker.ask<TeamDocumentAnswer>(TEAM_DOCUMENT_REQUEST, undefined), {
      state: "document",
      path,
      text,
      hash: sha256(text),
    });
  } finally {
    tree.remove();
  }
});

test("a file with formatting and a key order of its own comes back byte for byte", async () => {
  const tree = tempTree("agent-profiles-document-");
  try {
    const text = oddTeamText();
    const path = tree.write("odd.team.json", text);
    const worker = openWorker(tree);

    const answer = await worker.ask<TeamDocumentAnswer>(TEAM_DOCUMENT_REQUEST, undefined);
    assert.equal(answer.state, "document", `the file parses as a team (${JSON.stringify(answer)})`);
    if (answer.state !== "document") return;
    assert.equal(answer.text, text, "the answer is the file, not the team the plugin read out of it");
    assert.equal(answer.text, textOnDisk(path), "and it matches the bytes on disk");
    assert.equal(answer.hash, sha256(text), "the hash is of those bytes");
    assert.notEqual(
      answer.text,
      teamFileText(JSON.parse(answer.text) as unknown),
      "the text is not the plugin's own rendering of the same team",
    );
  } finally {
    tree.remove();
  }
});

test("a file that is not there is refused, aimed or searched for", async () => {
  const tree = tempTree("agent-profiles-document-");
  try {
    const worker = openWorker(tree);
    const aimed = join(tree.dir, "absent.team.json");
    await assertUnavailable(worker.ask, { target: { path: aimed } }, "unreadable");
    await assertUnavailable(worker.ask, undefined, "none");
  } finally {
    tree.remove();
  }
});

test("a file that is not JSON is refused as the invalid file it is", async () => {
  const tree = tempTree("agent-profiles-document-");
  try {
    const path = tree.write("words.team.json", "team = { name: 'Test team' }\n");
    const worker = openWorker(tree);

    await assertUnavailable(worker.ask, { target: { path } }, "invalid");
  } finally {
    tree.remove();
  }
});

test("a file the shape rules refuse is refused as the file it is, not as missing", async () => {
  const tree = tempTree("agent-profiles-document-");
  try {
    // Valid JSON, a real team, and one key the shape does not know, which is what takes the
    // parsed object away and leaves no team to hand out.
    const path = tree.write(
      "notes.team.json",
      `${JSON.stringify({ ...validTeam(), ownerNotes: "a key the shape does not know" }, null, 2)}\n`,
    );
    const worker = openWorker(tree);

    await assertUnavailable(worker.ask, { target: { path } }, "refused");
  } finally {
    tree.remove();
  }
});

test("a named target answers for the file it names, not for the one the search would reach", async () => {
  const tree = tempTree("agent-profiles-document-");
  try {
    const bound = tree.write("bound.team.json", validTeamText({ team: { name: "Search team" } }));
    const named = tree.write(join("elsewhere", "chosen.team.json"), validTeamText({ team: { name: "Named team" } }));
    const worker = openWorker(tree);

    const unaided = await worker.ask<TeamDocumentAnswer>(TEAM_DOCUMENT_REQUEST, undefined);
    assert.equal(unaided.state, "document", `the search finds the file at or above the directory (${JSON.stringify(unaided)})`);
    assert.equal(unaided.state === "document" ? unaided.path : undefined, bound);

    const aimed = await worker.ask<TeamDocumentAnswer>(TEAM_DOCUMENT_REQUEST, { target: { path: named } });
    assert.equal(aimed.state, "document", `the named file is a document of its own (${JSON.stringify(aimed)})`);
    if (aimed.state !== "document") return;
    assert.equal(aimed.path, named, "answered at the path the request named");
    assert.equal(aimed.text, textOnDisk(named), "with that file's bytes");
    assert.equal(aimed.hash, sha256(aimed.text), "and that file's hash");
    assert.notEqual(aimed.text, textOnDisk(bound), "and not the bytes of the file the search reached");
  } finally {
    tree.remove();
  }
});

test("the request reads only, under each check variable and without one", async () => {
  for (const name of CHECK_ENVIRONMENTS) {
    const tree = tempTree("agent-profiles-document-");
    try {
      const text = validTeamText();
      tree.write("bound.team.json", text);
      const worker = openWorker(tree, { env: { [name]: "1", HOME: tree.dir } });

      const answer = await worker.ask<TeamDocumentAnswer>(TEAM_DOCUMENT_REQUEST, undefined);
      assert.equal(answer.state, "document", `${name}: a check still gets its file (${JSON.stringify(answer)})`);
      assert.deepEqual(worker.fs.records, [], `${name}: not one call that could change anything was made`);
    } finally {
      tree.remove();
    }
  }

  const tree = tempTree("agent-profiles-document-");
  try {
    const text = validTeamText();
    tree.write("bound.team.json", text);
    // The guard off, so "wrote nothing" is a measurement: the activation installs its copy and
    // the request is the only thing left in the window the test compares. The install runs in
    // the activation's own passes, so the measurement waits for it to settle first.
    const worker = openWorker(tree, { env: { HOME: tree.dir } });
    await settle();

    const before = worker.fs.records.length;
    assert.ok(before > 0, "the run itself did write, so the empty window below means something");
    const answer = await worker.ask<TeamDocumentAnswer>(TEAM_DOCUMENT_REQUEST, undefined);
    assert.equal(answer.state, "document", JSON.stringify(answer));
    assert.deepEqual(worker.fs.records.slice(before), [], "answering the request asked the writer for nothing");
  } finally {
    tree.remove();
  }
});

test("a team file whose bytes are not valid UTF-8 is refused, not handed out with repaired text", async () => {
  const tree = tempTree("agent-profiles-document-");
  try {
    // One byte inside a member's instructions becomes 0xff, which begins no UTF-8
    // sequence. Decoded loosely the file still parses as a team, so the status side
    // sees a team while the bytes say there is no text at all: handing out the decoded
    // string would let a save write the replacement characters over the owner's file.
    const text = validTeamText();
    const bytes = new TextEncoder().encode(text);
    bytes[text.indexOf("pushing") + 3] = 0xff;
    const path = tree.write("broken.team.json", bytes);
    const worker = openWorker(tree);

    await assertUnavailable(worker.ask, { target: { path } }, "team");
    assert.deepEqual(worker.fs.records, [], "the refusal asked the writer for nothing at all");
    assert.deepEqual([...worker.fs.read(path)!], [...bytes], "and the file still holds the bytes it arrived with");
  } finally {
    tree.remove();
  }
});
