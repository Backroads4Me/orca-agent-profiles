// The custom editor for `*.team.json`, as a viewer.
//
// The viewer displays a team file and cannot write one (D54). The owner's agent edits the file
// through its own CLI, so the UI has no save, no draft, and no second writer to reconcile. What
// this file pins is the half that therefore carries all the weight:
//
//   - nothing the viewer does can put a byte in the file, and there is no box to type into;
//   - an outside change - the only change there is - reliably reaches the screen;
//   - a file it cannot read names the key it refused and sends the person to their agent, and
//     never implies the file is fine;
//   - what is wrong and what could not be checked are two different lists, and a badge says only
//     what the validator established: a slot nobody could ask about is `not checked here`, never
//     `missing` (amendments 2 and 55);
//   - the four slots, the lead, the members and their state are drawn as the file holds them.
//
// `mockEditorHost` is Orca's own stand-in for the custom editor host, so the session, the document
// events and the in-memory file are the real ones.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { mockEditorHost } from "orca/testing";

import { BROWSER_FILE_LIMIT_BYTES, EDITOR_ENTRY, EDITOR_OUT, EDITOR_STYLES } from "../dev/browser-targets.ts";
import { decodeTeam, UnrepresentableDocument } from "../src/editor/team-document.ts";
import {
  createDisplayStateStore,
  DURABLE_KEYS,
  DISPLAY_STATE_KEY,
  headlineTone,
  MEMBER_FIELDS,
  startTeamViewer,
  type FrameStorage,
} from "../src/editor/team-editor.ts";
import { BADGE_SLOTS, badgeFor, teamStatus, type BadgeLayer, type BadgeSlot, type BadgeTone } from "../src/editor/team-status.ts";
import { createTeamViewer } from "../src/editor/team-viewer.ts";
import { gateIssues, type HostFacts, type Member, type TeamFile } from "../src/shared/schema.ts";
import type { EditorContent, EditorSession, EditorSessionOptions, OrcaFrameApi } from "orca/frame";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Long enough to clear the placeholder floor (D11) and not one of the placeholder words. */
const WHEN = "Handles the part of the work that fits its role and reports what it did.";

function member(name: string, extra: Partial<Member> = {}): Member {
  return { name, whenToUse: WHEN, agent: "pi", writes: false, ...extra };
}

/** A team the structure rules accept, with one writer so the "at least one writer" rule holds. */
function teamOf(names: readonly string[], extra: Partial<TeamFile> = {}): TeamFile {
  return {
    schemaVersion: 1,
    team: { name: "Test team" },
    lead: { name: "Lead", bot: "lead-bot", agent: "pi" },
    members: names.map((name, index) => member(name, index === 0 ? { writes: true } : {})),
    ...extra,
  };
}

function textOf(team: TeamFile): string {
  return `${JSON.stringify(team, null, 2)}\n`;
}

/** A host that answers every rule, so a test can show what a checked team looks like. */
const ANSWERING_HOST: HostFacts = {
  installedAgents: ["pi"],
  modelListing: (agent) => (agent === "pi" ? { state: "listed", models: ["gpt-test"] } : { state: "unlistable" }),
  effortsFor: () => ["low", "high"],
};

/** A host that has never heard of the agent the file names. */
const MISSING_AGENT_HOST: HostFacts = {
  installedAgents: ["codex"],
  modelListing: () => ({ state: "unlistable" }),
  effortsFor: () => "unknown",
};

/** The frame's microtask handoffs need to pass before a redraw lands. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
  await Promise.resolve();
}

// ---------------------------------------------------------------------------
// The document: what the viewer holds, and the refusal that keeps a file intact.
// ---------------------------------------------------------------------------

test("a team decodes to the author's own object, not to what the schema would fill in", () => {
  // The viewer prints what it holds, so a decoded team carrying the schema's defaults would show
  // the person values their file never had, and they would ask their agent for keys that do not
  // exist.
  const withAuthorKeys = { ...teamOf(["Engineer", "Reviewer"]), order: ["Reviewer", "Engineer"], note: "kept as written " };
  const text = `${JSON.stringify(withAuthorKeys, null, 2)}\n`;

  const decoded = decodeTeam({ kind: "text", text });

  assert.deepEqual(Object.keys(decoded), Object.keys(withAuthorKeys), "the keys the author wrote, in the order they wrote them");
  assert.deepEqual((decoded as unknown as { note: string }).note, "kept as written ", "the author's own text, spaces and all");
  assert.deepEqual(decoded.members.map((each) => each.name), ["Engineer", "Reviewer"]);
  assert.equal(
    decoded.members[1]?.enabled,
    undefined,
    "an absent key stays absent: filling it in would report a value the file does not hold",
  );
});

test("a document the viewer cannot read is a reason that names the key, never an empty team", () => {
  const cases: { name: string; text: string; names: string }[] = [
    { name: "not JSON", text: "{ this is not JSON", names: "not valid JSON" },
    { name: "a list at the top level", text: "[1,2,3]", names: "the top level is not an object" },
    { name: "no team", text: JSON.stringify({ lead: {}, members: [] }), names: "team is missing or is not an object" },
    { name: "no lead", text: JSON.stringify({ team: {}, members: [] }), names: "lead is missing or is not an object" },
    { name: "members is not a list", text: JSON.stringify({ team: {}, lead: {}, members: {} }), names: "members is missing or is not an array" },
    { name: "a member is not an object", text: JSON.stringify({ team: {}, lead: {}, members: ["Engineer"] }), names: "members.0 is not an object" },
  ];
  for (const each of cases) {
    assert.throws(
      () => decodeTeam({ kind: "text", text: each.text }),
      (error: unknown) => {
        assert.ok(error instanceof UnrepresentableDocument, `${each.name}: refused as an unrepresentable document`);
        assert.match(
          (error as Error).message,
          new RegExp(each.names.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
          `${each.name}: the reason names the key that stopped it`,
        );
        return true;
      },
    );
  }
});

// ---------------------------------------------------------------------------
// The one promise a viewer makes: it cannot write.
// ---------------------------------------------------------------------------

test("nothing the viewer does can put a byte in the file", async () => {
  const text = textOf(teamOf(["Engineer", "Reviewer"]));
  const editorHost = mockEditorHost({ text });
  // Every door the frame API offers that could put bytes or a request outside the frame: the
  // document's edit, `files.saveAs`, `shell.openExternal`, `host.call` and `plugin.request`. The
  // session's own two write methods are watched where they land, not where they are called - the
  // host declares them non-configurable, so no wrapper can stand in front of them - which is
  // `editorHost.edits` and the file text, both asserted below.
  const writes: string[] = [];
  const documentApi = editorHost.orca.document;
  if (documentApi === undefined) throw new Error("the mock editor host must offer a document API");
  const frame: OrcaFrameApi = {
    ...editorHost.orca,
    document: watching(documentApi, "document", writes, ["applyEdit"]),
    files: editorHost.orca.files === undefined ? undefined : watching(editorHost.orca.files, "files", writes, ["saveAs"]),
    shell: editorHost.orca.shell === undefined ? undefined : watching(editorHost.orca.shell, "shell", writes, ["openExternal"]),
    host: watching(editorHost.orca.host, "host", writes, ["call"]),
    plugin: watching(editorHost.orca.plugin, "plugin", writes, ["request"]),
  };

  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(storageOver(frame, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      // Everything a person can do to a viewer, and the two things Orca itself does to it.
      root.every("button")[0]?.dispatch("click");
      root.every("button").find((node) => node.textContent === "Show")?.dispatch("click");
      editorHost.setTheme("light");
      editorHost.replace(textOf(teamOf(["Engineer", "Reviewer", "Verifier"])));
      await settle();
      editorHost.replace("{ half a file, written by an agent mid-sentence");
      await settle();
      await editorHost.flush();
      await settle();

      assert.deepEqual(
        writes,
        [],
        "no applyEdit, saveAs, openExternal, host.call or plugin.request left the frame, whatever happened while it was open",
      );
      assert.deepEqual(editorHost.edits, [], "and the host recorded no edit either, refused ones included");
      assert.equal(editorHost.text, "{ half a file, written by an agent mid-sentence", "the file is what the last outside write left");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("no copy of the team file reaches the plugin's storage, settings or secrets", async () => {
  // The frame cannot write the file, and it must not keep a copy of it either: durable plugin storage
  // outlives the tab. A reviewer persisted every open document through `storage.set` while the whole
  // suite stayed green, so all three durable surfaces are watched here, not the one that was probed.
  const text = textOf(teamOf(["Engineer", "Reviewer"]));
  const editorHost = mockEditorHost({ text });
  const durable: DurableWrite[] = [];
  const frame = durableWatch(editorHost.orca, durable);
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(frame, { mount: root as never });
      await editor.viewer.ready();
      await settle();

      // A person's whole session with the page, and the two things Orca itself does to it.
      root.every("button")[0]?.dispatch("click");
      root.every("button").find((node) => node.textContent === "Show")?.dispatch("click");
      editorHost.setTheme("light");
      editorHost.replace(textOf(teamOf(["Engineer", "Translator"])));
      await settle();
      editorHost.replace("{ half a file, written by an agent mid-sentence");
      await settle();
      await editorHost.flush();
      await settle();

      assertOnlyDeclaredDurableWrites(durable, text);
      for (const write of durable) {
        const packed = JSON.stringify(write.value) ?? "";
        assert.ok(!packed.includes(WHEN), `${write.surface}.set(${write.key}) carries the file's own prose`);
        assert.ok(!packed.includes(text.slice(0, 40)), `${write.surface}.set(${write.key}) carries the head of the file`);
      }
      assert.equal(editorHost.text, "{ half a file, written by an agent mid-sentence", "and the file is what the last outside write left");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("the fold is the durable write the viewer is allowed, and it still lands", async () => {
  // The guard above is not a blanket ban, and a guard that banned every durable write would fail this
  // test: folding has to outlive the tab or it is not worth storing.
  const text = textOf(teamOf(["Engineer", "Reviewer"]));
  const editorHost = mockEditorHost({ text });
  const durable: DurableWrite[] = [];
  const frame = durableWatch(editorHost.orca, durable);
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(frame, { mount: root as never });
      await editor.viewer.ready();
      await settle();

      const toggle = memberRows(root)[0]?.every("button").find((node) => node.className === "member-toggle");
      assert.equal(toggle?.textContent, "Hide", "there is a member to fold, so this control is not vacuous");
      toggle?.dispatch("click");
      await settle();

      assert.equal(durable.length, 1, `folding persisted exactly one write, got: ${JSON.stringify(durable)}`);
      assert.deepEqual(durable[0], { surface: "storage", key: DISPLAY_STATE_KEY, value: { collapsedMembers: ["Engineer"] } });
      assertOnlyDeclaredDurableWrites(durable, text);
      assert.equal(editorHost.text, text, "and the file heard nothing about it, byte for byte");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("the viewer draws no box to type into", async () => {
  // The write path is gone, and with it the whole class of bug where uncommitted text is committed
  // against the wrong member or destroyed by a redraw. A box with nothing behind it is how that
  // class comes back, so the frame is checked for the boxes themselves.
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      assertReadOnlyPage(root);
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// Refresh: the only way the file changes is from outside, so that has to work.
// ---------------------------------------------------------------------------

test("the session's replace path alone carries an outside change to the screen", async () => {
  // `onReplace` carries a value the session has accepted, which is the ordinary case now that nothing
  // on the tab side can hold work back. The document listener is deaf here, so this path is the only
  // thing that can move the screen: delete its wiring and this test dies.
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const viewer = createTeamViewer({ frame: frameWithDeafDocumentListener(editorHost.orca) });
  const redraws: number[] = [];
  try {
    await viewer.ready();
    const stop = viewer.onDidChange(() => redraws.push(redraws.length));

    editorHost.replace(textOf(teamOf(["Engineer", "Translator"])));
    await settle();
    assert.ok(redraws.length > 0, "the replace path woke the view with the document listener deaf");
    assert.deepEqual(
      viewer.value().members.map((each) => each.name),
      ["Engineer", "Translator"],
      "and the value it holds is the file's, not the one it opened with",
    );

    editorHost.replace(textOf(teamOf(["Engineer", "Translator", "Verifier"])));
    await settle();
    assert.equal(viewer.value().members.length, 3, "again, for a second change");
    stop();
  } finally {
    viewer.dispose();
    editorHost.dispose();
  }
});

test("the document listener alone carries a change the session never accepted", async () => {
  // The document listener is the gate the viewer cannot afford to lose, because it is the only path
  // that carries bytes: an accepted change has to redraw with the session's replace handler swallowed,
  // and a file that cannot be decoded has to arrive as a refusal, which no session ever accepts.
  // Delete its wiring and this test dies.
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const viewer = createTeamViewer({ frame: frameWithDeafSession(editorHost.orca) });
  const redraws: number[] = [];
  try {
    await viewer.ready();
    const stop = viewer.onDidChange(() => redraws.push(redraws.length));

    editorHost.replace(textOf(teamOf(["Engineer", "Translator"])));
    await settle();
    assert.ok(redraws.length > 0, "the document listener woke the view with the session deaf");
    assert.deepEqual(
      viewer.value().members.map((each) => each.name),
      ["Engineer", "Translator"],
      "and redrew from the bytes it was sent",
    );

    editorHost.replace("{ half a file, written by an agent mid-sentence");
    await settle();
    assert.match(viewer.status().headline, /not shown as a team/, "and the bytes no session can accept still arrive");
    assert.notEqual(viewer.refusal(), undefined, "and it says why, rather than going on showing the old team");
    stop();
  } finally {
    viewer.dispose();
    editorHost.dispose();
  }
});

/**
 * A frame whose session replays the open document through the host and then hands its replace handler to
 * the test instead of to the host. The frame typing does not say that a replace arrives only after
 * `decode` ran for the same document, so a viewer cannot lean on that: this lets a test offer the handler
 * a value the session never decoded.
 */
function frameWithTestHeldReplace(frame: OrcaFrameApi): { readonly frame: OrcaFrameApi; replaceWith(value: unknown): void } {
  const documentApi = frame.document;
  if (documentApi === undefined) throw new Error("the mock editor host must offer a document API");
  let emit: ((value: unknown) => void) | undefined;
  return {
    frame: {
      ...frame,
      document: {
        ...documentApi,
        session: async <T,>(options?: EditorSessionOptions<T>): Promise<EditorSession<T>> => {
          const opened = await documentApi.session(options);
          const held = Object.create(opened) as EditorSession<T>;
          Object.defineProperty(held, "onReplace", {
            value: (handler: (value: unknown) => void) => {
              emit = handler;
              return { dispose: () => { emit = undefined; } };
            },
          });
          return held;
        },
      },
    },
    replaceWith(value: unknown): void {
      if (emit === undefined) throw new Error("the viewer has not registered its replace handler yet");
      emit(value);
    },
  };
}

test("the value the session replaces with is the value shown, pinned by a session that never decoded it", async () => {
  // What this pins is the handler's own `decoded = value`: the typing does not promise that `decode` ran
  // for the document being replaced, so the viewer has to take what it is handed, and deleting that
  // assignment fails here. What it does not pin is what Orca's own shell does on an outside change. There
  // `rebase` decodes first and the replace carries that same value, so on the real path the two
  // assignments cannot be told apart - which is why this session is synthetic, and why D54 says so.
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const held = frameWithTestHeldReplace(editorHost.orca);
  const viewer = createTeamViewer({ frame: held.frame });
  const redraws: number[] = [];
  try {
    await viewer.ready();
    const stop = viewer.onDidChange(() => redraws.push(redraws.length));
    assert.deepEqual(viewer.value().members.map((each) => each.name), ["Engineer", "Reviewer"], "the team it opened with");

    held.replaceWith(teamOf(["Engineer", "Translator"]));
    assert.deepEqual(
      viewer.value().members.map((each) => each.name),
      ["Engineer", "Translator"],
      "the value the session handed over is the value the viewer holds, though its decode never saw it",
    );
    assert.ok(redraws.length > 0, "and the view was told to redraw");
    stop();
  } finally {
    viewer.dispose();
    editorHost.dispose();
  }
});

test("an outside change redraws the members, the slots and the cards", async () => {
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();
      assert.deepEqual(memberRows(root).map(rowNames), ["Engineer", "Reviewer"]);

      // An agent rewrites the file: a member goes, a slot changes, a problem arrives.
      const next = teamOf(["Engineer", "Translator"]);
      next.members[1].model = "gpt-test";
      editorHost.replace(textOf(next));
      await settle();

      const rows = memberRows(root);
      assert.deepEqual(rows.map(rowNames), ["Engineer", "Translator"], "the screen holds the members the file holds now");
      assert.equal(fieldsOf(rows[1] as FakeElement)["Model"], "gpt-test", "a slot the file changed is drawn as the file changed it");
      assert.ok(
        cardLines(root, "held").some((line) => /^members\.1\.model: /.test(line)),
        "and the cards are redrawn with the rows, not left from the first draw",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a file that could not be read is drawn as soon as it can be", async () => {
  // The session never opened for this file, so the document event is the only thing that can tell
  // the viewer the bytes are different now. This is the path a person takes most: their agent
  // fixes the file while the tab is open.
  const editorHost = mockEditorHost({ text: "{ not a team yet" });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      assert.match(headlineText(root), /not valid JSON/);
      assert.deepEqual(memberRows(root), [], "and no member is shown for a file it never read");

      editorHost.replace(textOf(teamOf(["Engineer", "Reviewer"])));
      await settle();

      assert.equal(editor.viewer.refusal(), undefined, "the reason is gone the moment the file decodes");
      const held = editor.viewer.status().held.length;
      assert.ok(held > 0, "a frame with no host facts has something to report as unchecked");
      assert.equal(
        headlineText(root),
        `Team OK. ${held} ${held === 1 ? "value was" : "values were"} not checked on this host, so they are shown as unverified.`,
        "the headline counts exactly the entries the held card lists",
      );
      assert.deepEqual(memberRows(root).map(rowNames), ["Engineer", "Reviewer"], "and the members appear without a reload");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a file that stops being readable says so instead of showing the old team", async () => {
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();
      assert.deepEqual(memberRows(root).map(rowNames), ["Engineer", "Reviewer"]);

      // Reading a file must not throw back at the host that told us about it: `decode` runs inside
      // Orca's own document dispatch, and an exception there lands in the loop that serves every
      // handler in the frame, this one included.
      const rejections: unknown[] = [];
      const watch = (reason: unknown): void => {
        rejections.push(reason);
      };
      process.on("unhandledRejection", watch);
      let announced: unknown;
      try {
        editorHost.replace("{ an agent half-wrote this");
      } catch (error) {
        announced = error;
      }
      assert.equal(announced, undefined, "an unreadable outside change is reported, not thrown");
      await settle();
      process.off("unhandledRejection", watch);
      assert.deepEqual(rejections, [], "and nothing the viewer does with it fails behind the host's back");

      assert.match(headlineText(root), /not valid JSON/);
      assert.deepEqual(memberRows(root), [], "the team it read a moment ago is not left on screen as if it were current");
      assert.ok(
        cardLines(root, "problems").some((line) => /^file: /.test(line)),
        "and the reason is on the card that names what is wrong",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// Badges: one slot, one layer, and the layer is half of the fact.
// ---------------------------------------------------------------------------

test("each slot at each layer earns the label the table rules", () => {
  // The four slots the viewer reports, at the four things a validator can have established. A slot
  // that could not be asked about must never be labelled as one that was found wanting.
  assert.deepEqual([...BADGE_SLOTS], ["agent", "whenToUse", "model", "effort"], "the four slots are the four the lead chooses on");
  // Spelled out rather than read back out of the table the view reads: a test that compares the
  // badges against the same table cannot notice the table being wrong.
  const EXPECTED: [BadgeSlot, BadgeLayer, BadgeTone, string][] = [
    ["agent", "structure", "problem", "agent unusable"],
    ["agent", "host", "warning", "agent not offered"],
    ["agent", "incomplete", "warning", "agent missing"],
    ["agent", "unverified", "neutral", "agent not checked here"],
    ["whenToUse", "structure", "problem", "whenToUse empty"],
    ["whenToUse", "host", "warning", "whenToUse refused"],
    ["whenToUse", "incomplete", "warning", "whenToUse empty"],
    ["whenToUse", "unverified", "neutral", "whenToUse not checked here"],
    ["model", "structure", "problem", "model unusable"],
    ["model", "host", "warning", "model not offered"],
    ["model", "incomplete", "warning", "model missing"],
    ["model", "unverified", "neutral", "model not checked here"],
    ["effort", "structure", "problem", "effort unusable"],
    ["effort", "host", "warning", "effort refused"],
    ["effort", "incomplete", "warning", "effort missing"],
    ["effort", "unverified", "neutral", "effort not checked here"],
  ];
  for (const [slot, layer, tone, label] of EXPECTED) {
    assert.deepEqual(
      badgeFor("members.0", [{ path: `members.0.${slot}`, layer }]),
      { tone, label },
      `${slot} at ${layer}`,
    );
  }

  const quiet = badgeFor("members.0", [
    { path: "members.1.agent", layer: "structure" },
    { path: "members.0", layer: "structure" },
  ]);
  assert.deepEqual(quiet, { tone: "problem", label: "read the list" }, "an entry with no slot of its own still sends the person to the list");
  assert.equal(badgeFor("members.0", []), undefined, "and a member with nothing to report carries no badge");
});

test("a slot nobody could check reads not checked here, never missing", async () => {
  // This is the shipped path: the frame has no filesystem and no CLI, so every host rule arrives
  // unanswered. Labelling that `missing` tells the owner their machine lacks something that was
  // never asked about.
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      const badges = badgesOf(memberRows(root)[0] as FakeElement);
      assert.deepEqual(
        badges[0],
        { tone: "neutral", label: "agent not checked here" },
        `the first slot with something to say is the agent, and it says nobody could ask: ${JSON.stringify(badges)}`,
      );
      for (const badge of badges) {
        assert.doesNotMatch(
          badge.label,
          /missing|no such|not installed|absent/,
          `"${badge.label}" claims the machine lacks something nothing checked`,
        );
      }
      assert.ok(
        cardLines(root, "held").some((line) => /members\.0\.agent: could not check on this host/.test(line)),
        "and the held card carries the same fact, with its reason",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("only the validator may call a slot missing, and only when it found the slot empty", () => {
  const empty = teamOf(["Engineer"]);
  empty.members[0].agent = "";
  const status = teamStatus(empty, ANSWERING_HOST);
  assert.deepEqual(
    badgeFor("members.0", status.entries),
    { tone: "warning", label: "agent missing" },
    "a host that answered, and found the slot empty: that is the one case `missing` is owed",
  );

  const notInstalled = teamStatus(teamOf(["Engineer"]), MISSING_AGENT_HOST);
  assert.deepEqual(
    badgeFor("members.0", notInstalled.entries),
    { tone: "warning", label: "agent not offered" },
    "a host that answered and turned the value down says so, and does not call it missing",
  );
  assert.ok(
    notInstalled.problems.some((issue) => issue.path === "members.0.agent" && issue.layer === "host"),
    "and an answer that turns a value down is a problem in words too, not only an amber badge",
  );

  const unusable = teamStatus({ ...teamOf(["Engineer"]), members: [{ ...member("Engineer"), agent: 7 as unknown as string }] }, ANSWERING_HOST);
  assert.equal(
    badgeFor("members.0", unusable.entries)?.label,
    "agent unusable",
    "a value too malformed to use is the structure layer's, not the host's",
  );
});

test("a member's badge is its own, and the lead's is the lead's", () => {
  const team = teamOf(["Engineer", "Reviewer"]);
  team.members[1].agent = "";
  const status = teamStatus(team, ANSWERING_HOST);
  assert.equal(badgeFor("members.0", status.entries), undefined, "the member with nothing to report wears nothing");
  assert.equal(badgeFor("members.1", status.entries)?.label, "agent missing");
  assert.equal(badgeFor("lead", status.entries), undefined, "and the lead is reported at its own path");

  const leadless = teamStatus({ ...teamOf(["Engineer"]), lead: { name: "Lead", bot: "lead-bot", agent: "" } }, ANSWERING_HOST);
  assert.equal(badgeFor("lead", leadless.entries)?.label, "agent missing", "a lead with no agent is the lead's own problem");
});

// ---------------------------------------------------------------------------
// The two cards, the headline, and how a refused file is described.
// ---------------------------------------------------------------------------

test("the problems card names what is wrong and the headline sends the person to their agent", async () => {
  const broken = teamOf(["Engineer", "Reviewer"]);
  delete (broken.members[1] as Partial<Member>).whenToUse;
  const editorHost = mockEditorHost({ text: textOf(broken) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      assert.equal(headlineTone(editor.viewer.status()), "problem");
      assert.match(
        headlineText(root),
        /ask your agent to fix/i,
        "the headline says who can fix it, because this view cannot and the file is not the person's to type into",
      );
      assert.match(cardTitle(root, "problems"), /wrong with this file/i);
      assert.ok(
        cardLines(root, "problems").some((line) => /^members\.1\.whenToUse: /.test(line)),
        `the problem is on the card, at the path that names it: ${cardLines(root, "problems").join(" | ")}`,
      );
      assert.ok(
        memberRows(root)[1]?.every("li").some((line) => /^members\.1\.whenToUse: /.test(line.textContent)) ?? false,
        "and the same fact is said on the row of the member it belongs to, not only on the card",
      );
      assert.deepEqual(cardLines(root, "held"), []);
      assert.match(cardEmpty(root, "held") ?? "", /nothing was left unchecked/i);
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a file the strict schema refuses still draws its team and names the key it refused", async () => {
  // The strict schema is the last thing between a typo and a team that loads, so the frame has to
  // show the key it refused next to the team that is still there: not an empty page, and not a file
  // that looks fine. `teamOf` builds a valid team, so the unrecognized key is the only defect here.
  const team = teamOf(["Engineer", "Reviewer"]) as unknown as Record<string, unknown>;
  const members = team.members as Record<string, unknown>[];
  members[1]!.oops = "yes";
  const text = JSON.stringify(team);
  const editorHost = mockEditorHost({ text });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      assert.match(headlineText(root), /will not load as a team/, "the headline refuses to call the file fine");
      assert.ok(
        cardLines(root, "problems").some((line) => line.includes("members.1.oops") && line.includes('unrecognized key "oops"')),
        `the problems card carries the validator's own line, got: ${cardLines(root, "problems").join(" | ")}`,
      );
      assert.deepEqual(memberRows(root).map(rowNames), ["Engineer", "Reviewer"], "and the team that is readable is still drawn");
      assert.match(root.drawnText(), /ask your agent/i, "the person is sent to the agent that can fix it");
      assert.equal(editorHost.text, text, "and the file was not touched by being refused");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("the held card lists what this host could not check, and never calls it a problem", async () => {
  // Amendment 2: a profile the plugin could not check on this machine blocks Import and Install
  // and nothing here. The viewer is the one surface that must show it without colouring it wrong.
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();
      assert.match(headlineText(root), /^Team OK\./, "a value nobody could check is not a problem, and the headline says so in words");
      assert.equal(headlineTone(editor.viewer.status()), "unverified", "nothing here blocks anything");
      assert.deepEqual(cardLines(root, "problems"), [], "the problems card stays empty for a file that is well formed");
      assert.match(cardEmpty(root, "problems") ?? "", /loads as a team/i, "and says so plainly");
      const held = cardLines(root, "held");
      assert.ok(held.length >= 2, `the unanswered rules are listed: ${held.join(" | ")}`);
      assert.ok(held.every((line) => /could not check on this host/.test(line)), "each one says it could not be checked");
      assert.ok(
        held.some((line) => /^members\.0\.model:/.test(line) || /^members\.0\.agent:/.test(line)),
        "including the slots the file sets and nobody here can answer for",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("what the destructive paths refuse is what the held card lists", () => {
  // The viewer is not on the destructive paths, so the values it shows as unchecked are exactly
  // the ones Import and Install wait for. If the two lists ever disagree, the viewer is either
  // hiding a blocker or inventing one.
  const status = teamStatus(teamOf(["Engineer"]), undefined);
  const importGate = gateIssues({ issues: [], unverified: status.held }, "import");
  assert.deepEqual(
    importGate.map((issue) => issue.path),
    status.held.map((entry) => entry.path),
    "the same entries, in the same order",
  );
  assert.deepEqual(teamStatus(teamOf(["Engineer"]), ANSWERING_HOST).held, [], "and a host that answers leaves nothing held");
});

test("a slot is compared by the shared helper, so spacing and case are not a missing value", () => {
  // Amendment 75: one comparison, or the validator and the viewer start disagreeing about one file
  // and a badge says `missing` about a value the file clearly carries.
  const spaced = teamOf(["Engineer"]);
  spaced.members[0].agent = "  PI  ";
  const status = teamStatus(spaced, ANSWERING_HOST);
  assert.deepEqual(
    status.problems.filter((issue) => issue.path === "members.0.agent"),
    [],
    "an agent that differs from the installed id by case and spaces is the same agent",
  );
  assert.equal(badgeFor("members.0", status.entries)?.label, undefined, "and it earns no badge for it");
  assert.ok(
    status.members[0]?.lines.some((line) => /no model set/.test(line)),
    "while the slot that really is absent is still reported",
  );
});

test("a refused file is described as a file that cannot be read, not as a team with nobody in it", async () => {
  const editorHost = mockEditorHost({ text: "{ not a team yet" });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      assert.match(headlineText(root), /ask your agent to fix that key/i);
      assert.match(headlineText(root), /left exactly as it is/i, "and says the viewer changed nothing");
      assert.ok(
        cardLines(root, "problems").some((line) => /^file: this is not a team file: it is not valid JSON/.test(line)),
        `the reason names the key: ${cardLines(root, "problems").join(" | ")}`,
      );
      assert.deepEqual(cardLines(root, "held"), []);
      assert.deepEqual(fieldsOf(root.every("dl").find((node) => node.className === "team-fields") as FakeElement), {});
      assert.deepEqual(memberRows(root), []);
      assert.ok(
        root.every("p").some((node) => node.className === "empty" && /nothing is shown until/i.test(node.textContent)),
        "the member list says why it is empty rather than sitting there empty",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// The team as drawn: the lead, the members, their slots and their state.
// ---------------------------------------------------------------------------

test("the viewer draws the lead, then one row per member with the slots it chooses on", async () => {
  const team = teamOf(["Engineer", "Reviewer"]);
  team.members[1].model = "gpt-test";
  team.members[1].effort = "low";
  const editorHost = mockEditorHost({ text: textOf(team) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      const lead = root.every("section").find((node) => node.className === "lead");
      assert.ok(lead !== undefined, "the lead is drawn as the file names it, above the members");
      assert.equal(lead?.every("h2")[0]?.textContent, "Lead");
      assert.deepEqual(fieldsOf(lead as FakeElement), { Bot: "lead-bot", Agent: "pi", "Model (intended)": "not set" });

      const rows = memberRows(root);
      assert.deepEqual(rows.map(rowNames), ["Engineer", "Reviewer"]);
      assert.deepEqual(fieldsOf(rows[1] as FakeElement), {
        "When to use": WHEN,
        "Not for": "not set",
        Agent: "pi",
        Model: "gpt-test",
        Effort: "low",
        Instructions: "not set",
        Selectable: "auto",
      });
      assert.deepEqual(
        MEMBER_FIELDS.map((each) => each.label),
        ["When to use", "Not for", "Agent", "Model", "Effort", "Instructions"],
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a member the file hides is hidden, not gone, and a writer is named one", async () => {
  const team = teamOf(["Engineer", "Ghost"]);
  team.members[1].enabled = false;
  const editorHost = mockEditorHost({ text: textOf(team) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      const rows = memberRows(root);
      assert.deepEqual(rows.map(rowNames), ["Engineer", "Ghost"], "a hidden member is still a member the file holds");
      assert.ok(
        badgesOf(rows[1] as FakeElement).some((badge) => badge.label === "hidden from the lead"),
        "and it says what `enabled: false` means, rather than leaving it to be guessed",
      );
      assert.ok(
        badgesOf(rows[0] as FakeElement).some((badge) => badge.label === "may write"),
        "the writer the team needs is named on its row",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("two members with the same name draw two rows, each with its own values", async () => {
  // Names are labels, not identities: `whenToUse` and everything else belong to the member in the
  // file's order, and a person comparing two alike members has to be able to read both.
  const team = teamOf(["Twin", "Twin"]);
  team.members[1].whenToUse = "The second of the two, as the file spells it.";
  const editorHost = mockEditorHost({ text: textOf(team) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      const rows = memberRows(root);
      assert.equal(rows.length, 2, "two members, two rows, however alike their names are");
      assert.deepEqual(rows.map(rowNames), ["Twin", "Twin"]);
      assert.equal(fieldsOf(rows[0] as FakeElement)["When to use"], WHEN);
      assert.equal(fieldsOf(rows[1] as FakeElement)["When to use"], "The second of the two, as the file spells it.");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("an absent model is said as an absence, not as a value", async () => {
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      const row = memberRows(root)[0] as FakeElement;
      assert.equal(fieldsOf(row)["Model"], "not set", "the file holds no model, and the row says so");
      assert.ok(
        row.every("li").some((line) => /no model set; the agent's own default runs/.test(line.textContent)),
        "and the validator's line says what that absence means for the run",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// Display state: the plugin's own storage, never the team file.
// ---------------------------------------------------------------------------

test("folding a member stores display state and posts nothing to the file", async () => {
  const text = textOf(teamOf(["Engineer", "Reviewer"]));
  const editorHost = mockEditorHost({ text });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      const toggle = memberRows(root)[0]?.every("button").find((node) => node.className === "member-toggle");
      assert.equal(toggle?.textContent, "Hide", "a member starts open");
      toggle?.dispatch("click");
      await settle();

      const folded = memberRows(root)[0] as FakeElement;
      assert.equal(folded.every("button").find((node) => node.className === "member-toggle")?.textContent, "Show");
      assert.equal(folded.every("dd").length, 0, "a folded member keeps its head and gives up the values it was showing");
      assert.deepEqual(stored.get(DISPLAY_STATE_KEY), { collapsedMembers: ["Engineer"] }, "the fold is display state");
      assert.deepEqual(editorHost.edits, [], "and the file heard nothing about it");
      assert.equal(editorHost.text, text, "byte for byte");

      folded.every("button").find((node) => node.className === "member-toggle")?.dispatch("click");
      await settle();
      assert.ok((memberRows(root)[0] as FakeElement).every("dd").length > 0, "and it opens again");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("collapsed sections round-trip through the plugin's own storage", async () => {
  const stored = new Map<string, unknown>();
  const store = createDisplayStateStore(storageFrame(stored));
  await store.save({ collapsedMembers: ["Engineer", "Reviewer"] });
  assert.deepEqual(await store.load(), { collapsedMembers: ["Engineer", "Reviewer"] });
  assert.deepEqual(stored.get(DISPLAY_STATE_KEY), { collapsedMembers: ["Engineer", "Reviewer"] });
});

test("a value from storage that is not a list of names is no state at all", async () => {
  for (const junk of [null, "Engineer", 7, ["Engineer"], { collapsedMembers: "Engineer" }, { collapsedMembers: [1, true] }]) {
    const stored = new Map<string, unknown>([[DISPLAY_STATE_KEY, junk]]);
    const store = createDisplayStateStore(storageFrame(stored));
    assert.deepEqual(await store.load(), { collapsedMembers: [] }, `${JSON.stringify(junk)} is not display state`);
  }
});

test("a frame whose storage the host refuses still shows the team", async () => {
  const refused = async () => {
    throw new Error("refused");
  };
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer"])) });
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(
        {
          ...editorHost.orca,
          storage: {
            get: refused,
            set: refused,
            delete: async () => undefined,
            keys: async () => [],
            onDidChange: () => ({ dispose: () => undefined }),
          },
        },
        { mount: root as never },
      );
      await editor.viewer.ready();
      await settle();
      assert.deepEqual(memberRows(root).map(rowNames), ["Engineer"], "a lost fold is a lost fold, not a lost team");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

// ---------------------------------------------------------------------------
// The frame the host loads.
// ---------------------------------------------------------------------------

test("the viewer never offers to save, undo or discard anything", async () => {
  // The write path is not hidden, it is gone, so the page must not read as though it had one: not a
  // Save affordance, not a "your changes are unsaved" promise, not a discard escape from a merge
  // that no longer happens. A half-rebuilt affordance is what this catches.
  const editorHost = mockEditorHost({ text: textOf(teamOf(["Engineer", "Reviewer"])) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();

      assertReadOnlyPage(root);
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("the frame Orca loads contains no write call at all", () => {
  // The runtime test proves the viewer never calls these. This one is stronger and cheaper: the code
  // the host actually loads does not contain them at all, so there is no call left to reach. Every
  // door the frame API offers that could put bytes or a request anywhere is listed, not only the two
  // that could rewrite the open file - `saveAs` writes somewhere else with a consent dialog a viewer
  // has no business raising, and `host.call`/`plugin.request` are the two doors a call of any name
  // can be walked through.
  const html = readFileSync(`${repoRoot}/${EDITOR_OUT}`, "utf8");
  const doors: [string, RegExp][] = [
    ["document.applyEdit", /\bapplyEdit\b/],
    ["a session send", /\bsession\b[^;{]*\.change\s*\(/],
    ["files.saveAs", /\bsaveAs\b/],
    ["shell.openExternal", /\bopenExternal\b/],
    ["host.call", /\bhost\s*\.\s*call\s*\(/],
    ["plugin.request", /\bplugin\s*\.\s*request\s*\(/],
  ];
  for (const [name, pattern] of doors) {
    assert.doesNotMatch(html, pattern, `the shipped frame contains no ${name}`);
  }

  // Durable writes are the other way a copy of the file survives the tab. The frame may persist its one
  // declared display-state key through `storage` and nothing anywhere else: `settings` and `secrets` are
  // never written at all, and every durable write names the declared key rather than something invented.
  assert.doesNotMatch(html, /\b(?:settings|secrets)\s*\.\s*set\s*\(/, "the shipped frame writes no setting and no secret");
  const durableCalls = [...html.matchAll(/\b(storage|settings|secrets)\s*\.\s*set\s*\(/g)];
  assert.ok(durableCalls.length > 0, "the frame does persist its display state, so this scan is not about an artifact that writes nothing");
  for (const call of durableCalls) {
    const at = (call.index ?? 0) + call[0].length;
    const argument = html.slice(at, at + 40);
    assert.match(
      argument,
      new RegExp(`^(?:DISPLAY_STATE_KEY|"${DISPLAY_STATE_KEY}")`),
      `the shipped frame's ${call[1]}.set writes something other than the declared display-state key: ${argument}`,
    );
  }
});

test("the manifest names the frame the build emits", () => {
  // The build reads `EDITOR_OUT` out of this manifest, so this pins the wiring rather than catching
  // a typo: if the editor stops being contributed for `.team.json`, or its entry moves out of
  // `dist/`, the build refuses to run and this is the test that says why.
  const manifest = JSON.parse(readFileSync(`${repoRoot}/orca-plugin.json`, "utf8")) as {
    contributes: { customEditors: { entry?: string; extensions?: string[] }[] };
  };
  const editor = manifest.contributes.customEditors.find((each) => each.extensions?.includes(".team.json"));
  assert.ok(editor !== undefined, "the manifest contributes a custom editor for .team.json");
  assert.equal(editor?.entry, EDITOR_OUT, "the entry Orca is told to load is the file the build writes");
});

test("the editor frame the host loads stays inside the plugin's own size budget", () => {
  // What Orca loads is `dist/team-editor.html`: the bundled script and the stylesheet both inlined
  // into one file. Rebuilding the script in memory and adding a hand-written wrapper measured a
  // number the shipped file never had, and left the stylesheet out of it, so the stylesheet could
  // grow past the budget without the gate moving. This measures the file.
  const frame = `${repoRoot}/${EDITOR_OUT}`;
  assert.ok(existsSync(frame), `build before testing: ${EDITOR_OUT} is missing; run \`npm run build\``);
  for (const source of frameSources()) {
    assert.ok(
      statSync(frame).mtimeMs >= statSync(source).mtimeMs,
      `${EDITOR_OUT} is older than ${source.slice(repoRoot.length)}: run \`npm run build\` before \`npm run test\``,
    );
  }

  const html = readFileSync(frame, "utf8");
  const bytes = Buffer.byteLength(html, "utf8");
  assert.ok(bytes > 100_000, `the frame carries the schema and zod, not a stub (${bytes} bytes)`);
  // Orca's artifact validation gives a panel or custom editor entry 10 MiB. The plugin holds this
  // frame to 1 MiB of its own so the zod payload is noticed the day it grows.
  assert.ok(
    bytes <= BROWSER_FILE_LIMIT_BYTES,
    `the frame Orca loads is ${bytes} bytes, over the ${BROWSER_FILE_LIMIT_BYTES}-byte budget the plugin sets itself`,
  );
  // The figure D37 quotes for the shipped artifact, printed rather than hand-copied so the record can
  // be checked against a run. It is a different measurement from the two `size the whole of
  // src/shared ...` lines `tests/paths.test.ts` prints: those bundle the shared modules in each
  // shape and do not move when the frame's own code is deleted, so a reader must not take either for
  // this file. `APS_SIZE_REPORT=1 npm test` prints all three.
  if (process.env.APS_SIZE_REPORT !== undefined) {
    console.log(`size the frame Orca loads, the bytes of ${EDITOR_OUT}: ${bytes} bytes of the ${BROWSER_FILE_LIMIT_BYTES}-byte budget`);
  }
  // A frame that lost its stylesheet would still load, look unstyled in Orca and measure
  // smaller, which is exactly what a size gate must refuse.
  assert.match(html, /\.member\s*\{/, "the frame inlines its stylesheet");
  assert.doesNotMatch(html, /\beval\s*\(/, "the frame must not compile a string (the static editor pass refuses it)");
  assert.doesNotMatch(html, /\bnew\s+Function\b/, "the frame must not compile a string (the static editor pass refuses it)");
});

/** Everything the frame's bytes depend on: its entry, its stylesheet, and what sits between. */
function frameSources(): string[] {
  const under = (dir: string): string[] =>
    readdirSync(`${repoRoot}/${dir}`, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? under(`${dir}/${entry.name}`) : [`${repoRoot}/${dir}/${entry.name}`],
    );
  return [`${repoRoot}/${EDITOR_ENTRY}`, `${repoRoot}/${EDITOR_STYLES}`, ...under("src/editor"), ...under("src/shared")];
}

// ---------------------------------------------------------------------------
// The frame, stood in for so the view can be inspected in Node.
// ---------------------------------------------------------------------------

/** The element surface the view uses: a read-only page, so no values and no keyboard. */
class FakeElement {
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, (() => void)[]>();
  className = "";
  private own = "";
  parentNode: FakeElement | null = null;

  readonly tag: string;

  constructor(tag: string) {
    this.tag = tag;
  }

  get tagName(): string {
    return this.tag;
  }

  get textContent(): string {
    return this.children.length > 0 ? this.children.map((child) => child.textContent).join("") : this.own;
  }

  set textContent(next: string) {
    this.own = next;
    for (const child of this.children) child.parentNode = null;
    this.children.length = 0;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentNode?.removeChild(node);
      node.parentNode = this;
    }
    this.children.push(...nodes);
  }

  removeChild(node: FakeElement): FakeElement {
    const at = this.children.indexOf(node);
    if (at >= 0) this.children.splice(at, 1);
    if (node.parentNode === this) node.parentNode = null;
    return node;
  }

  addEventListener(type: string, handler: () => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(handler);
    this.listeners.set(type, existing);
  }

  /** Every element of this tag at or below here, in document order. */
  every(tag: string): FakeElement[] {
    const found: FakeElement[] = [];
    if (this.tag === tag) found.push(this);
    for (const child of this.children) found.push(...child.every(tag));
    return found;
  }

  /** Everything the page says, for a claim that must hold about the whole drawing. */
  drawnText(): string {
    return this.textContent;
  }

  dispatch(type: string): void {
    for (const handler of this.listeners.get(type) ?? []) handler();
  }
}

/** Every element below `node`, in document order. */
function descendants(node: FakeElement): FakeElement[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

/**
 * Everything the drawn page must not contain, and the one thing it must.
 *
 * The `Engineer` check is not decoration: the frame reads `globalThis.document` when it draws, so a
 * page that was never drawn into would satisfy every negative claim below for the wrong reason. It
 * has been checked that a mounted viewer puts its members here before the rest is trusted.
 */
function assertReadOnlyPage(root: FakeElement): void {
  const words = root.drawnText();
  assert.match(words, /Engineer/, "the page is drawn, so the checks that follow are not about an empty page");

  const all = descendants(root);
  for (const tag of ["input", "textarea", "select"]) {
    assert.deepEqual(all.filter((node) => node.tag === tag), [], `the frame draws no ${tag}`);
  }
  assert.deepEqual(
    all.filter((node) => node.getAttribute("contenteditable") !== null),
    [],
    "and nothing is editable in place",
  );

  const buttons = all.filter((node) => node.tag === "button");
  assert.ok(buttons.length > 0, "the controls left are the ones that only change the view");
  assert.deepEqual(
    buttons.filter((node) => node.className !== "member-toggle"),
    [],
    "and every button in the frame is a fold",
  );

  assert.doesNotMatch(words, /\bsave\b/i, "nothing on the page offers to save");
  assert.doesNotMatch(words, /\bdiscard\b|\brevert\b|\bundo\b/i, "and nothing offers to take work back");
  assert.doesNotMatch(words, /\bunsaved\b|\bedits? (are )?not (yet )?saved\b/i, "and nothing promises an edit that has not been written yet");
}

/**
 * Install a stand-in `document`, run `run`, and take it back down again.
 *
 * The frame reads `globalThis.document` when it draws, so two of these running at once would have
 * the later one's root receive the earlier one's draw, and the earlier one would then assert about
 * an empty page and pass for nothing. They are queued, one at a time.
 */
let domTurn: Promise<void> = Promise.resolve();

async function withDom<Out>(run: (root: FakeElement) => Promise<Out> | Out): Promise<Out> {
  const waiting = domTurn;
  let done: () => void = () => undefined;
  domTurn = new Promise<void>((resolve) => {
    done = resolve;
  });
  await waiting;
  const root = new FakeElement("div");
  const fake = {
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: (id: string) => (id === "root" ? root : null),
  };
  Object.defineProperty(globalThis, "document", { value: fake, configurable: true });
  try {
    return await run(root);
  } finally {
    Reflect.deleteProperty(globalThis, "document");
    done();
  }
}

/** The frame Orca gives the editor, with the plugin's storage backed by a map. */
function editorFrame(host: { orca: OrcaFrameApi }, stored: Map<string, unknown>): OrcaFrameApi {
  return storageOver(host.orca, stored);
}

/**
 * A frame whose document listener never hears anything, so only the session's `onReplace` can reach a
 * viewer. The initial document still arrives, because the viewer takes it from `document.get()` at open.
 */
function frameWithDeafDocumentListener(frame: OrcaFrameApi): OrcaFrameApi {
  const documentApi = frame.document;
  if (documentApi === undefined) throw new Error("the mock editor host must offer a document API");
  return { ...frame, document: { ...documentApi, onDidChange: () => ({ dispose: () => undefined }) } };
}

/**
 * A frame whose session swallows its replace handler, so only `document.onDidChange` can reach a
 * viewer. Everything else about the session is the host's own, disposal included.
 */
function frameWithDeafSession(frame: OrcaFrameApi): OrcaFrameApi {
  const documentApi = frame.document;
  if (documentApi === undefined) throw new Error("the mock editor host must offer a document API");
  return {
    ...frame,
    document: {
      ...documentApi,
      session: async <T,>(options?: EditorSessionOptions<T>): Promise<EditorSession<T>> => {
        // The host replays the open document through `decode` and rebases through it on every outside
        // change, so a session that only swallows `onReplace` still delivers bytes and the document
        // listener's own `take` is never load-bearing. After the opening replay this session takes
        // nothing and replaces nothing: from then on the only thing that can move the view is
        // `document.onDidChange`.
        let replayed = false;
        const opened = await documentApi.session({
          ...options,
          decode: (content: EditorContent) => {
            if (!replayed) {
              replayed = true;
              return (options?.decode?.(content) ?? null) as T;
            }
            // The one session this fixture ever wraps is the viewer's, instantiated with a nullable
            // value type (`TeamFile | null`), which is what a refused decode answers.
            return null as T;
          },
        });
        // `onReplace` is declared non-configurable, so it is shadowed on an object that inherits the
        // host's session rather than replaced on it: `value`, `change`, `flush` and `dispose` all stay
        // the host's own, read live.
        const deaf = Object.create(opened) as EditorSession<T>;
        Object.defineProperty(deaf, "onReplace", { value: () => ({ dispose: () => undefined }) });
        return deaf;
      },
    },
  };
}

/**
 * A stand-in for one sub-API of the frame that records every call to `methods` as
 * `<surface>.<name>` and then passes the call to the host unchanged.
 *
 * The watched members are the only own properties, so anything else the sub-API offers still
 * resolves the way the host declared it. A cast at the edge is the price of watching methods whose
 * host signatures are generic or overloaded - `host.call` and `plugin.request` both are - and the
 * call sites stay typed because the parameter and return types come from `T`.
 */
function watching<T extends object>(original: T, surface: string, writes: string[], methods: readonly string[]): T {
  const wrapper = Object.create(Object.getPrototypeOf(original) as object | null) as Record<string, unknown>;
  Object.assign(wrapper, original);
  for (const name of methods) {
    const value = (original as Record<string, unknown>)[name];
    if (typeof value !== "function") continue;
    wrapper[name] = (...args: unknown[]) => {
      const first = args[0];
      const detail =
        first === undefined
          ? ""
          : typeof first === "object"
            ? `(${Object.keys(first as object).join(",")})`
            : `(${String(first)})`;
      writes.push(`${surface}.${name}${detail}`);
      return (value as (...callArgs: unknown[]) => unknown).apply(original, args);
    };
  }
  return wrapper as unknown as T;
}

/** Any frame, with the plugin's storage backed by a map. */
type DurableSurface = "storage" | "settings" | "secrets";

/** One write to a surface that outlives the tab. */
type DurableWrite = { readonly surface: DurableSurface; readonly key: string; readonly value: unknown };

/**
 * A frame whose three durable surfaces - `storage`, `settings` and `secrets` - are watched in-memory
 * stores, so a test can see what would outlive the tab rather than only that a call was made. The
 * shipped host mock answers none of their setters (`unknown_method`), which is why a test that cares
 * about durability brings its own stores rather than using the host's.
 */
function durableWatch(orca: OrcaFrameApi, writes: DurableWrite[]): OrcaFrameApi {
  const cells: Record<DurableSurface, Map<string, unknown>> = {
    storage: new Map(),
    settings: new Map(),
    secrets: new Map(),
  };
  const surface = (name: DurableSurface) => ({
    get: async (key: string) => (cells[name].has(key) ? (cells[name].get(key) as never) : null),
    set: async (key: string, value: unknown) => {
      cells[name].set(key, value);
      writes.push({ surface: name, key, value });
      return null;
    },
    delete: async (key: string) => {
      cells[name].delete(key);
    },
    keys: async () => [...cells[name].keys()],
    onDidChange: () => ({ dispose: () => undefined }),
  });
  return {
    ...orca,
    storage: surface("storage") as unknown as OrcaFrameApi["storage"],
    settings: surface("settings") as unknown as OrcaFrameApi["settings"],
    secrets: surface("secrets") as unknown as OrcaFrameApi["secrets"],
  };
}

/**
 * What the viewer may persist: the keys the module declares, each holding what it declares. Anything
 * else is the reviewer's `team-file-copy` - a copy of the team file kept somewhere durable - and this
 * is where the suite says no.
 */
function assertOnlyDeclaredDurableWrites(writes: readonly DurableWrite[], documentText: string): void {
  const offenders: string[] = [];
  const bytes = documentText.replace(/\s+/g, "");
  for (const write of writes) {
    const declared = DURABLE_KEYS.find((entry) => entry.key === write.key);
    if (declared === undefined || !declared.is(write.value)) {
      offenders.push(`${write.surface}.set(${JSON.stringify(write.key)}) holds ${JSON.stringify(write.value)}, which no declared key may hold`);
      continue;
    }
    if (JSON.stringify(write.value)?.replace(/\s+/g, "").includes(bytes)) {
      offenders.push(`${write.surface}.set(${JSON.stringify(write.key)}) carries the document's own bytes`);
    }
  }
  assert.deepEqual(offenders, [], "nothing the viewer persists is a key it has not declared, or the team file itself");
}

/** Any frame, with the plugin's storage backed by a map. */
function storageOver(orca: OrcaFrameApi, stored: Map<string, unknown>): OrcaFrameApi {
  return {
    ...orca,
    storage: {
      get: async (key: string) => (stored.has(key) ? (stored.get(key) as never) : null),
      set: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
      delete: async (key: string) => {
        stored.delete(key);
      },
      keys: async () => [...stored.keys()],
      onDidChange: () => ({ dispose: () => undefined }),
    },
  };
}

/** A frame carrying only storage, backed by a map, for the display-state tests. */
function storageFrame(stored: Map<string, unknown>): { storage: FrameStorage } {
  return {
    storage: {
      get: async (key: string) => (stored.has(key) ? (stored.get(key) as never) : null),
      set: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Reading the drawn page.
// ---------------------------------------------------------------------------

function memberRows(root: FakeElement): FakeElement[] {
  return root.every("section").filter((node) => node.className.startsWith("member "));
}

function rowNames(row: FakeElement): string {
  return row.every("h2").find((node) => node.className === "member-name")?.textContent ?? "";
}

function badgesOf(row: FakeElement): { tone: string; label: string }[] {
  return row
    .every("span")
    .filter((node) => node.className.startsWith("badge "))
    .map((node) => ({ tone: node.className.slice("badge badge-".length), label: node.textContent }));
}

/** The `dt`/`dd` pairs a node draws directly, as the labels a person reads. */
function fieldsOf(node: FakeElement): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of node.every("div").filter((child) => child.className === "field")) {
    const label = line.children.find((child) => child.tag === "dt")?.textContent ?? "";
    out[label] = line.children.find((child) => child.tag === "dd")?.textContent ?? "";
  }
  return out;
}

function headlineText(root: FakeElement): string {
  return root.every("p").find((node) => node.className === "headline")?.textContent ?? "";
}

function card(root: FakeElement, kind: "problems" | "held"): FakeElement | undefined {
  return root.every("section").find((node) => node.className === `card card-${kind}`);
}

function cardTitle(root: FakeElement, kind: "problems" | "held"): string {
  return card(root, kind)?.every("h2")[0]?.textContent ?? "";
}

function cardLines(root: FakeElement, kind: "problems" | "held"): string[] {
  return (card(root, kind)?.every("li") ?? []).map((node) => node.textContent);
}

function cardEmpty(root: FakeElement, kind: "problems" | "held"): string | undefined {
  return card(root, kind)?.every("p").find((node) => node.className === "card-empty")?.textContent;
}
