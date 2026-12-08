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
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { mockEditorHost } from "orca/testing";
import ts from "typescript";

import { BROWSER_FILE_LIMIT_BYTES, EDITOR_ENTRY, EDITOR_OUT, EDITOR_STYLES } from "../dev/browser-targets.ts";
import { tempTree } from "../dev/fixtures.ts";
import { decodeTeam, UnrepresentableDocument } from "../src/editor/team-document.ts";
import {
  createDisplayStateStore,
  DURABLE_KEYS,
  DISPLAY_STATE_KEY,
  headlineTone,
  startTeamViewer,
  type FrameStorage,
} from "../src/editor/team-editor.ts";
import { FALLBACK_KEYS, PROFILE_FIELDS } from "../src/editor/declared-fields.ts";
import {
  CLAIMS,
  FILE_SAYS_BLANK,
  NEVER_DRAWN,
  NOT_SAID,
  VIEWER_REFUSAL,
  VIEWER_ROWS,
  VIEWER_VALUES,
  viewerFields,
  viewerFixture,
  viewerGroups,
  viewerText,
  type ViewerRendering,
  type ViewerSurface,
} from "./state-table.ts";
import { badgeFor, teamStatus } from "../src/editor/team-status.ts";
import { createTeamViewer } from "../src/editor/team-viewer.ts";
import { gateIssues, leadSchema, memberSchema, type HostFacts, type Member, type TeamFile } from "../src/shared/schema.ts";
import { DISPATCH_SKILL_DEFAULT, MEMBER_ENABLED_DEFAULT, PROJECT_MODE_DEFAULT, SELECTION_DEFAULT } from "../src/shared/defaults.ts";
import { TEAM_FILE_ENVIRONMENT_VARIABLE, nodeReadFs } from "../src/shared/team-target.ts";
import { teamAnswer } from "../src/worker/main.ts";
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

      assert.match(headlineText(root), /This file is not shown as a team\./, "the headline says the state in the plugin's own voice");
      assert.ok(
        cardLines(root, "problems").some((line) => /^file: this is not a team file: it is not valid JSON/.test(line)),
        `the decoder's reason is on the card that names what is wrong: ${cardLines(root, "problems").join(" | ")}`,
      );
      assert.deepEqual(memberRows(root), [], "and no member is shown for a file it never read");

      editorHost.replace(textOf(teamOf(["Engineer", "Reviewer"])));
      await settle();

      assert.equal(editor.viewer.refusal(), undefined, "the reason is gone the moment the file decodes");
      const held = editor.viewer.status().held.length;
      assert.ok(held > 0, "a frame with no host facts has something to report as unchecked");
      assertHeadlineEstablishes(headlineText(root), {
        reading: "Nothing was counted and nothing was reported. # {value was|values were} not checked on this host, so they are shown as unverified.",
        counts: [held],
      });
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

      assert.match(headlineText(root), /Ask your agent to fix the file;/, "and the headline sends the person to the one party that can act");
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

test("only a slot the file carries blank wears left blank, and no other answer borrows the word", () => {
  const empty = teamOf(["Engineer"]);
  empty.members[0].agent = "";
  const status = teamStatus(empty, ANSWERING_HOST);
  assert.deepEqual(
    badgeFor("members.0", status.entries),
    { tone: "warning", label: "agent left blank" },
    "the file carries the key and leaves it blank: that is the one case the word belongs to",
  );

  const notInstalled = teamStatus(teamOf(["Engineer"]), MISSING_AGENT_HOST);
  assert.deepEqual(
    badgeFor("members.0", notInstalled.entries),
    { tone: "warning", label: "agent not offered" },
    "a host that answered and turned the value down says so, and does not call it missing",
  );
  assert.ok(
    notInstalled.reported.some((issue) => issue.path === "members.0.agent" && issue.layer === "host"),
    "and an answer that turns a value down is said in words too, not only worn as an amber badge",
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
  assert.equal(badgeFor("members.1", status.entries)?.label, "agent left blank");
  assert.equal(badgeFor("lead", status.entries), undefined, "and the lead is reported at its own path");

  const leadless = teamStatus({ ...teamOf(["Engineer"]), lead: { name: "Lead", bot: "lead-bot", agent: "" } }, ANSWERING_HOST);
  assert.equal(badgeFor("lead", leadless.entries)?.label, "agent left blank", "a lead with no agent is the lead's own problem");
});

// ---------------------------------------------------------------------------
// The cards, the headline, and how a refused file is described.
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

test("a file the strict schema refuses still draws its team and names the keys it refused", async () => {
  // The strict schema is the last thing between a typo and a team that loads, so the frame has to
  // show the keys it refused next to the team that is still there: not an empty page, and not a file
  // that looks fine. `teamOf` builds a valid team, so an unrecognized key is the only defect here.
  //
  // The refusal is drawn at two counts on purpose. One refused entry puts `1` in the headline and
  // `1` in the expectation, and a frame that printed the digit as a character of its own sentence
  // rather than as the length of the list would answer both. The reported reading is drawn the same
  // way, at one entry and two.
  for (const fixture of [
    { label: "one key the schema does not know", keys: [[1, "oops"]] as [number, string][] },
    {
      label: "two keys, on two members",
      keys: [[1, "oops"], [0, "alsoOops"]] as [number, string][],
    },
  ]) {
    const team = teamOf(["Engineer", "Reviewer"]) as unknown as Record<string, unknown>;
    const members = team.members as Record<string, unknown>[];
    for (const [index, key] of fixture.keys) members[index]![key] = "yes";
    const text = JSON.stringify(team);
    const editorHost = mockEditorHost({ text });
    const stored = new Map<string, unknown>();
    try {
      await withDom(async (root) => {
        const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
        await editor.viewer.ready();
        await settle();

        // The counted reading's claim is a contract in words, so the sentence is matched verbatim
        // against the approved reading - which is what a regex over its facts could not do, since
        // `this file will load as a team` satisfies /will not load as a team/ only until the words
        // themselves are the test. The digit beside it is behaviour: it is checked against the
        // entries this fixture refuses, at either count, and never against a number here.
        const refused = editor.viewer.status().problems;
        assert.equal(
          refused.length,
          fixture.keys.length,
          `${fixture.label}: the fixture refuses ${String(fixture.keys.length)} ${fixture.keys.length === 1 ? "entry" : "entries"}, got ${refused.map((issue) => issue.path).join(", ")}`,
        );
        assertHeadlineEstablishes(headlineText(root), {
          reading: "# {problem|problems}: this file will not load as a team. Ask your agent to fix {it|them}; this view cannot.",
          counts: [refused.length],
        });
        for (const [index, key] of fixture.keys) {
          assert.ok(
            cardLines(root, "problems").some((line) => line.includes(`members.${String(index)}.${key}`) && line.includes(`unrecognized key "${key}"`)),
            `${fixture.label}: the problems card carries the validator's own line for ${key}, got: ${cardLines(root, "problems").join(" | ")}`,
          );
        }
        assert.deepEqual(memberRows(root).map(rowNames), ["Engineer", "Reviewer"], "and the team that is readable is still drawn");
        assert.match(root.drawnText(), /ask your agent/i, "the person is sent to the agent that can fix it");
        assert.equal(editorHost.text, text, "and the file was not touched by being refused");
        editor.dispose();
      });
    } finally {
      editorHost.dispose();
    }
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
      assertHeadlineEstablishes(headlineText(root), {
        reading: "Nothing was counted and nothing was reported. # {value was|values were} not checked on this host, so they are shown as unverified.",
        counts: [editor.viewer.status().held.length],
      });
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

test("the reported card carries what the rules raised without refusing, and the headline numbers it", async () => {
  // The digit in the headline is the length of the list the reported card draws, so a file the
  // rules raised something about is numbered where it is described (ruling S8). No state of the
  // frame ends its headline with a verdict: the quiet reading names the two counts in its place
  // (D63, D68), and the sweep at the end of this file is what holds that.
  // Two fixtures, not one. A single-entry file lets the digit in the sentence be the character `1`
  // written into an expectation and the test would never notice: the number has to come from the
  // length of the list the card draws, at two lengths, the way the held reading is read at two.
  for (const fixture of [
    { label: "one entry", entries: 1, team: teamOf(["Engineer"], { lead: { name: "Lead", bot: "lead-bot", agent: "" } }) },
    {
      label: "two entries",
      entries: 2,
      team: teamOf(["Engineer"], {
        lead: { name: "Lead", bot: "lead-bot", agent: "" },
        members: [member("Engineer", { writes: true, agent: "" })],
      }),
    },
  ]) {
    const editorHost = mockEditorHost({ text: textOf(fixture.team) });
    const stored = new Map<string, unknown>();
    try {
      await withDom(async (root) => {
        const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
        await editor.viewer.ready();
        await settle();
        const status = editor.viewer.status();
        const reported = cardLines(root, "reported");
        assert.equal(reported.length, fixture.entries, `${fixture.label}: the card lists each entry the rules reported: ${reported.join(" | ")}`);
        assert.deepEqual(status.problems.map((issue) => issue.path), [], "nothing about this file is refused by a rule");
        assertHeadlineEstablishes(headlineText(root), {
          reading: "# {entry|entries} reported. The file loads as a team, and each one is listed under the card it belongs to.",
          counts: [reported.length],
        });
        assert.equal(headlineTone(status), "unverified", "the reading is the amber of unfinished business, not the green of a clean file");
        assert.deepEqual(cardLines(root, "problems"), [], "and none of it is drawn under the card that says what is wrong with the file");
        assert.ok(
          reported.every((line) => /^[a-z0-9.]+: /.test(line)),
          `each entry names the path it was raised at: ${reported.join(" | ")}`,
        );
        editor.dispose();
      });
    } finally {
      editorHost.dispose();
    }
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
  assert.deepEqual(
    status.members[0]?.lines ?? [],
    [],
    "and the member carries no line of the frame's own: an absent `model` raises nothing, because the agent's own default running is what an absent model means",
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

      assert.match(headlineText(root), /ask your agent to fix the file/i, "the headline says who can act");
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
      assert.deepEqual(fieldsOf(lead as FakeElement), {
        Bot: "lead-bot",
        Agent: "pi",
        "Model (intended)": NOT_SAID,
        Instructions: NOT_SAID,
        "Dispatch skill": `enabled (the default: ${NOT_SAID})`,
        "Project mode": `pr-only (the default: ${NOT_SAID})`,
        Icon: NOT_SAID,
        Color: NOT_SAID,
      });

      const rows = memberRows(root);
      assert.deepEqual(rows.map(rowNames), ["Engineer", "Reviewer"]);
      assert.deepEqual(fieldsOf(rows[1] as FakeElement), {
        "When to use": WHEN,
        "Not for": NOT_SAID,
        Agent: "pi",
        Model: "gpt-test",
        Effort: "low",
        Instructions: NOT_SAID,
        Writes: "false",
        Folders: NOT_SAID,
        Selectable: `auto (the default: ${NOT_SAID})`,
        Fallback: NOT_SAID,
        Enabled: `enabled (the default: ${NOT_SAID})`,
        Icon: NOT_SAID,
        Color: NOT_SAID,
      });
      assert.deepEqual(
        PROFILE_FIELDS.map((each) => each.label),
        [
          "When to use",
          "Not for",
          "Agent",
          "Model",
          "Effort",
          "Instructions",
          "Writes",
          "Folders",
          "Selectable",
          "Fallback",
          "Enabled",
          "Icon",
          "Color",
        ],
        "every field the member schema declares is printed, in the order it declares them",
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
      assert.equal(fieldsOf(row)["Model"], NOT_SAID, "the file holds no model, and the row says the file does not say");
      assert.deepEqual(
        row.every("li").map((line) => line.textContent).filter((line) => /model/.test(line ?? "")),
        [],
        "and the row raises no entry for it: a slot the rules say nothing about is not a finding the frame can make up",
      );
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("the frame lists what the worker lists, for one file read by both", async () => {
  // Both surfaces answer one question about one file: what did the rules raise about this member?
  // The frame answered it twice - the validator's entries, and sentences of its own about the slots
  // - so a file with one unchosen agent drew three entries for that member where the worker's own
  // answer held one. One file now, read by the worker's `teamAnswer` and by the frame, and the two
  // lists have to be the same entries at the same paths in the validator's own words. The frame has
  // no host facts, so what the worker could answer and the frame could not is held by both and
  // compared separately; what is compared here is what the rules raise, which no host can change.
  const tree = tempTree("agent-profiles-editor-tie-");
  try {
    const text = textOf({
      ...teamOf(["Engineer", "Verifier"]),
      lead: { name: "Lead", bot: "lead-bot", agent: "" },
      members: [member("Engineer", { agent: "", writes: true }), member("Verifier", { agent: "pi" })],
    });
    const path = tree.write("tie.team.json", text);
    const answer = teamAnswer({
      env: { [TEAM_FILE_ENVIRONMENT_VARIABLE]: path },
      cwd: tree.dir,
      selfDir: join(tree.dir, "plugin-self"),
      readFs: nodeReadFs,
    });
    assert.equal(answer.state, "team", "the fixture is a team both surfaces can read");
    if (answer.state !== "team") return;
    const worker = answer.issues.filter((entry) => entry.layer !== "unverified").map((entry) => `${entry.path}: ${entry.message}`);
    assert.ok(worker.length > 0, `the rules raise something to compare: ${worker.join(" | ")}`);

    const editorHost = mockEditorHost({ text });
    const stored = new Map<string, unknown>();
    try {
      await withDom(async (root) => {
        const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
        await editor.viewer.ready();
        await settle();
        const status = editor.viewer.status();
        const frame = [...status.problems, ...status.reported].map((entry) => `${entry.path}: ${entry.message}`);
        assert.deepEqual(
          [...frame].sort(),
          [...worker].sort(),
          `the frame lists the validator's entries and nothing else; the worker answered ${JSON.stringify(worker.sort())} and the frame drew ${JSON.stringify([...frame].sort())}`,
        );

        // The owner's case in particular: one member whose agent nobody chose is one entry at that
        // member's own path, with no companion entry for the model or the effort of the same member.
        const row = memberRows(root)[0] as FakeElement;
        const lines = row.every("li").map((line) => line.textContent ?? "").filter((line) => line.startsWith("members.0."));
        assert.deepEqual(
          lines.filter((line) => !/could not check on this host/.test(line)),
          worker.filter((line) => line.startsWith("members.0.")),
          "and the member's own list is the worker's entries for that member, entry for entry",
        );
        editor.dispose();
      });
    } finally {
      editorHost.dispose();
    }
  } finally {
    tree.remove();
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

function card(root: FakeElement, kind: "problems" | "reported" | "held"): FakeElement | undefined {
  return root.every("section").find((node) => node.className === `card card-${kind}`);
}

function cardTitle(root: FakeElement, kind: "problems" | "reported" | "held"): string {
  return card(root, kind)?.every("h2")[0]?.textContent ?? "";
}

function cardLines(root: FakeElement, kind: "problems" | "reported" | "held"): string[] {
  return (card(root, kind)?.every("li") ?? []).map((node) => node.textContent);
}

function cardEmpty(root: FakeElement, kind: "problems" | "reported" | "held"): string | undefined {
  return card(root, kind)?.every("p").find((node) => node.className === "card-empty")?.textContent;
}

// ---------------------------------------------------------------------------
// The declared fields: every field of the file, printed as the file declares it.
//
// These tests are generated from `VIEWER_ROWS` in `tests/state-table.ts`, one row per
// declared field per way a file can hold it, for the same reason the panel's screens are:
// a screen whose expectations are written beside it is a screen that can drift from the
// file it claims to display. The rows fix the sentences; the fixtures below are the only
// thing that varies between them.
// ---------------------------------------------------------------------------

/** Mount one group's file and read back what the frame drew. */
async function drawGroup<Out>(surface: ViewerSurface, rendering: ViewerRendering, run: (root: FakeElement) => Out): Promise<Out> {
  const editorHost = mockEditorHost({ text: viewerText(surface, rendering) });
  const stored = new Map<string, unknown>();
  try {
    return await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();
      const drawn = run(root);
      editor.dispose();
      return drawn;
    });
  } finally {
    editorHost.dispose();
  }
}

/** The entry the rows of one surface read: the lead's card, or the first member's row. */
function drawnEntry(root: FakeElement, surface: ViewerSurface): DrawnEntry {
  // Each surface is the block the frame draws for that entry of the file: the member row, the
  // lead card, or the team block above them. A row is read out of its own block, so a value that
  // reached the wrong block is a row that fails rather than a page that happens to mention it.
  const entry =
    surface === "lead"
      ? root.every("section").find((node) => node.className === "lead")
      : surface === "team"
        ? root.every("dl").find((node) => node.className === "team-fields")
        : memberRows(root)[0];
  return {
    fields: entry === undefined ? {} : fieldsOf(entry),
    heading: entry?.every("h2").find((node) => node.className === "member-name")?.textContent,
    labels: entry === undefined ? [] : entry.every("dt").map((node) => node.textContent),
    page: root.drawnText(),
    // What a refused page owes, read off the page rather than off an entry, because a refused file
    // has no entry to read: the reason, who can fix it, and the plain statement that nothing shows.
    fieldCount: root.every("div").filter((node) => node.className === "field").length,
    roster: memberRows(root).length,
    leadCard: root.every("section").some((node) => node.className === "lead"),
    screens: {
      "#headline": headlineText(root) === "" ? undefined : headlineText(root),
      "#problem": cardLines(root, "problems").find((line) => line.startsWith("file: ")),
      "#empty": root.every("p").find((node) => node.className === "empty")?.textContent,
    },
  };
}

type DrawnEntry = {
  fields: Record<string, string>;
  heading: string | undefined;
  labels: string[];
  page: string;
  /** Every `div.field` on the page, however it got there. A refused file draws none. */
  fieldCount: number;
  /** Member rows and the lead card: a file the viewer never read has neither. */
  roster: number;
  leadCard: boolean;
  /** The sentences a refused page must hold, keyed by the label the rows name them with. */
  screens: Record<string, string | undefined>;
};

/** Every string the fixture holds for one surface, arrays and nested objects flattened. */
function ownValues(value: unknown): string[] {
  if (typeof value === "string") return value.trim().length >= 2 ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(ownValues);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(ownValues);
  return [];
}

/** Every string the fixtures put in the file, from every block of it. */
function fileValues(): string[] {
  // The refused page is drawn over a file whose member, lead and team block all carry text, so a
  // leak is any of them: forbidding only the surface under test would let the team's name, or the
  // other entry's, reach a page that was never allowed to read the file.
  return ownValues(VIEWER_VALUES);
}

/** Whether the page carries the author's own text, at word edges rather than inside another word. */
function ownText(page: string, value: string): boolean {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`).test(page);
}

for (const group of viewerGroups()) {
  test(`the viewer draws each ${group.surface} field as the file declares it (${group.rendering})`, async () => {
    assert.ok(group.rows.length > 0, "a group with no rows would prove nothing by mounting nothing");
    const drawn = await drawGroup(group.surface, group.rendering, (root) => drawnEntry(root, group.surface));
    if (group.rendering === "refused") {
      // A refused file is not an empty page. The frame names the key the strict rules refused, says
      // who can fix it, and says plainly that nothing is shown until the file can be read; and none
      // of the file's own contents may be on it, because none of it was read. The sentences are what
      // these rows hold: without them the field rows would pass on a screen that showed nothing.
      assert.equal(drawn.fieldCount, 0, "no field of either entry is drawn over a file that could not be read");
      assert.equal(drawn.heading, undefined, "and neither entry's name is drawn");
      assert.equal(drawn.roster, 0, "a file the viewer never read draws no roster");
      assert.equal(drawn.leadCard, false, "and no lead card");
      for (const row of group.rows) {
        if (row.expect === NEVER_DRAWN) {
          assert.ok(!drawn.labels.includes(row.label), `${row.id}: the label ${row.label} appeared over a refused file`);
          continue;
        }
        const actual = drawn.screens[row.label];
        assert.equal(
          actual,
          row.expect,
          `${row.id}: a refused page must read ${JSON.stringify(row.expect)}, and read ${JSON.stringify(actual)}`,
        );
      }
      for (const value of fileValues()) {
        assert.ok(
          !ownText(drawn.page, value),
          `${group.surface}: the refused page carries ${JSON.stringify(value)} out of a file that was never read`,
        );
      }
      return;
    }
    for (const row of group.rows) {
      const actual = row.label === "#heading" ? drawn.heading : drawn.fields[row.label];
      assert.equal(actual, row.expect, `${row.id}: the file says ${JSON.stringify(row.expect)}, the page said ${JSON.stringify(actual)}`);
    }
  });
}

test("the frame prints no 'not set' anywhere, in any state", async () => {
  // The wording the ruling replaced: `not set` does not say whether the file left a key
  // out or filled it with nothing, which is the ambiguity a screen may not keep.
  for (const group of viewerGroups()) {
    const drawn = await drawGroup(group.surface, group.rendering, (root) => drawnEntry(root, group.surface));
    assert.ok(!drawn.page.includes("not set"), `${group.surface}/${group.rendering} still prints "not set"`);
  }
});

// ---------------------------------------------------------------------------
// The frame's own sentences: one closed set, checked in both directions.
// ---------------------------------------------------------------------------

/**
 * The prose the frame authors, as a closed set. A word is approved by being this text, with holes
 * only where the answer and not the frame supplies the characters: `#` is a count, which the test
 * compares with the length of the list it numbers, and `{a|b}` is a form the answer enumerates.
 * Nothing else is the frame speaking. An unlisted verdict word then fails on the structure of the
 * words it lives in, not on somebody remembering to forbid the word - the same enforcement the state
 * table gets from being a closed set derived from the data rather than a list of things not to say.
 *
 * The set is held against what the frame draws, not against what its author remembers writing: the
 * test walks the mounted page and judges every word a person can read - the headline, the card
 * headings, the line a card shows when it has nothing to list, the field labels, the badges, the
 * fold's word, and the refused page. A heading is where a claim hid for a whole round:
 * `Not checked on this host, so the file is fine` sat in a card's `h2` and the suite stayed green,
 * because the set was compared only against the three kinds of node somebody had thought to name.
 *
 * `undrawn` is what the drawings owe the set: an approved word must be drawn by at least one page
 * unless it is marked here with the reason nothing draws it and the test that watches it instead.
 * The mark is checked both ways, because one of these sentences was declared unreachable by a
 * decision while the `profile/absent` page was drawing it, and a mechanism justified by a reason
 * that is false is one edit away from being deleted on the strength of that reason.
 *
 * What this list cannot do, stated where it is kept: putting a word on it is an approval, not a
 * proof. A sentence false about the file, written into the frame's sources *and* onto this list,
 * passes every test here - the list is held against the frame's words, and a wrong word the frame
 * agrees to is still a wrong word it agrees to. So the list answers "may the frame say this", never
 * "is this true": whether a claim about a file is established belongs to the worker's answer and to
 * `tests/state-table.ts` (D63, D68), and the rules' own messages belong to `CLAIMS`, not here. What
 * the list does buy is that new prose on a page cannot arrive unannounced, and that the enumeration
 * cannot be narrowed quietly, because it comes off the mounted page rather than from a list of node
 * types somebody keeps. D70 holds the whole rule.
 */
type FrameSentence = {
  /** The words exactly as a source the frame reads writes them, so the readings over sources are exact. */
  readonly from: string;
  /** The words as a page must show them: `#` is a count, `{a|b}` is a form the answer enumerates. */
  readonly text: string;
  /** Why no page draws this, and what watches it instead. Checked: a marked word that is drawn fails. */
  readonly undrawn?: string;
  /** The claim turned inside out, for the entries that make a claim about the file. */
  readonly negations?: readonly string[];
};

const FRAME_SENTENCES: readonly FrameSentence[] = [
  // What the frame calls its own parts of the page. A heading is the largest text on the screen and
  // the first thing a person reads, which is exactly why it carries a claim if any word does.
  { from: "Team", text: "Team" },
  { from: "What is wrong with this file", text: "What is wrong with this file", negations: ["Nothing is wrong with this file"] },
  { from: "Reported by the rules", text: "Reported by the rules", negations: ["Nothing was reported by the rules"] },
  { from: "Not checked on this host", text: "Not checked on this host", negations: ["Checked on this host"] },
  { from: "(no name)", text: "(no name)" },
  { from: "Hide", text: "Hide" },
  {
    from: "Show",
    text: "Show",
    undrawn: "the states the table mounts are all unfolded; the fold rows above read this word off the button they fold",
  },

  // The label beside each declared field: the words that tell a person which key of the file they
  // are reading, so a label that drifts from the key it names is itself a wrong claim.
  { from: "Name", text: "Name" },
  { from: "Description", text: "Description" },
  { from: "When to use", text: "When to use" },
  { from: "Not for", text: "Not for" },
  { from: "Agent", text: "Agent" },
  { from: "Model", text: "Model" },
  { from: "Model (intended)", text: "Model (intended)" },
  { from: "Effort", text: "Effort" },
  { from: "Instructions", text: "Instructions" },
  { from: "Writes", text: "Writes" },
  { from: "Folders", text: "Folders" },
  { from: "Selectable", text: "Selectable" },
  { from: "Fallback", text: "Fallback" },
  { from: "Enabled", text: "Enabled" },
  { from: "Icon", text: "Icon" },
  { from: "Color", text: "Color" },
  { from: "Bot", text: "Bot" },
  { from: "Dispatch skill", text: "Dispatch skill" },
  { from: "Project mode", text: "Project mode" },

  // What the frame says when the file said nothing. These are the frame's sentences, not the file's
  // silence: a value the file carries is the file's text, and a value the schema would have refused is
  // the file's bytes, but a key that is missing is answered with words the frame chose. The words that
  // introduce a fallback line belong here too - the file wrote `fallback`, never `when`.
  { from: "the file does not say", text: "the file does not say", negations: ["the file says it"] },
  { from: "the file says it is blank", text: "the file says it is blank", negations: ["the file says it is not blank"] },
  { from: "enabled", text: "enabled" },
  { from: "disabled", text: "disabled" },
  { from: "agent", text: "agent" },
  { from: "model", text: "model" },
  { from: "effort", text: "effort" },
  { from: "when", text: "when" },
  { from: "${named} (the default: ${NOT_SAID})", text: "auto (the default: the file does not say)" },
  { from: "${named} (the default: ${NOT_SAID})", text: "enabled (the default: the file does not say)" },
  { from: "${named} (the default: ${NOT_SAID})", text: "pr-only (the default: the file does not say)" },

  // The words a badge wears. A badge is a thing the rules raised (D67), so each word names an entry
  // the validator can raise. The ones no state here raises carry the reason and are left to the table
  // of pairs in `tests/badges.test.ts`, which earns them from `validateTeam`.
  { from: "agent unusable", text: "agent unusable" },
  { from: "agent left blank", text: "agent left blank", undrawn: "no mounted state carries an `agent` the file filled with nothing; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "agent not offered", text: "agent not offered", undrawn: "the frame has no host facts, so no host entry is ever raised; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "agent not checked here", text: "agent not checked here" },
  { from: "whenToUse empty", text: "whenToUse empty" },
  { from: "model unusable", text: "model unusable", undrawn: "no mounted state refuses a model at the structure layer; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "model not offered", text: "model not offered", undrawn: "the frame has no host facts, so no host entry is ever raised; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "model not checked here", text: "model not checked here", undrawn: "no mounted state holds a model on its own; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "effort unusable", text: "effort unusable", undrawn: "no mounted state refuses an effort at the structure layer; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "effort refused", text: "effort refused", undrawn: "the frame has no host facts, so no host entry is ever raised; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "effort not checked here", text: "effort not checked here", undrawn: "no mounted state holds an effort on its own; tests/badges.test.ts earns this pair from validateTeam" },
  { from: "read the list", text: "read the list" },
  { from: "hidden from the lead", text: "hidden from the lead" },
  { from: "may write", text: "may write" },

  // The sentences. Each says something about the file, so each is held to its words and to the
  // opposite that must never be acceptable.
  {
    from: "Nothing the rules refused about this file; it loads as a team.",
    text: "Nothing the rules refused about this file; it loads as a team.",
    negations: ["Something the rules refused about this file; it does not load as a team."],
  },
  {
    from: "Nothing the rules reported without refusing it.",
    text: "Nothing the rules reported without refusing it.",
    negations: ["Something the rules reported without refusing it."],
  },
  { from: "Nothing was left unchecked.", text: "Nothing was left unchecked.", negations: ["Much was left unchecked."] },
  {
    from: "Nothing is shown until the file can be read as a team.",
    text: "Nothing is shown until the file can be read as a team.",
    negations: ["Everything is shown although the file cannot be read as a team."],
  },
  {
    from: "This team has no members yet.",
    text: "This team has no members yet.",
    undrawn: "no state in the table mounts a team whose `members` array is empty; the reading over the sources is what watches this word",
    negations: ["This team has many members already."],
  },
  {
    from: "Waiting for Orca to send this file. Nothing has been read yet.",
    text: "Waiting for Orca to send this file. Nothing has been read yet.",
    undrawn: "every state in the table hands the frame a document; the reading over the sources is what watches this first screen",
    negations: ["Waiting for Orca to send this file. Everything has been read already."],
  },
  {
    from: '${String(problemCount)} ${problemCount === 1 ? "problem" : "problems"}: this file will not load as a team. Ask your agent to fix ${problemCount === 1 ? "it" : "them"}; this view cannot.',
    text: "# {problem|problems}: this file will not load as a team. Ask your agent to fix {it|them}; this view cannot.",
    negations: ["# {problem|problems}: this file will load as a team. Ask your agent to fix {it|them}; this view can."],
  },
  {
    from: '${String(reportedCount)} ${reportedCount === 1 ? "entry" : "entries"} reported. The file loads as a team, and each one is listed under the card it belongs to.',
    text: "# {entry|entries} reported. The file loads as a team, and each one is listed under the card it belongs to.",
    negations: [
      "# {entry|entries} reported. The file never loads as a team, and none of them is listed under a card it belongs to.",
      "# {entry|entries} reported. The file does not load as a team, and each one is listed under the card it belongs to.",
    ],
  },
  {
    from: 'Nothing was counted and nothing was reported. ${String(heldCount)} ${heldCount === 1 ? "value was" : "values were"} not checked on this host, so they are shown as unverified.',
    text: "Nothing was counted and nothing was reported. # {value was|values were} not checked on this host, so they are shown as unverified.",
    negations: ["Everything was counted and everything was reported. # {value was|values were} checked on this host, so they are shown as verified."],
  },
  {
    from: "Nothing was counted and nothing was reported.",
    text: "Nothing was counted and nothing was reported.",
    undrawn: "needs a file with nothing counted, nothing reported and nothing held, and the frame has no filesystem and no CLI to answer a host rule; the reading over the sources is what watches it",
    negations: ["Something was counted and something was reported."],
  },
  {
    from: "This file is not shown as a team. Ask your agent to fix the file; it is left exactly as it is.",
    text: "This file is not shown as a team. Ask your agent to fix the file; it is left exactly as it is.",
    negations: ["This file is shown as a team. Ask your agent to fix the file; it is not left as it is."],
  },
];

/**
 * The sentence turned into a matcher. `#` is a count, and `{a|b}` is one of the word forms the answer
 * enumerates in its own source - both are the answer's text, so everywhere the frame chose the words
 * the matcher is exact. A hole that matched "anything at all" was the leak: a clause slipped into it
 * and the sentence still matched, which is how a negation passed for the reading it denies.
 */
function approvedPattern(text: string): RegExp {
  const escape = (chunk: string): string => chunk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let body = "";
  for (const part of text.split(/(#|\{[^}]*\})/)) {
    if (part === "#") body += "\\d+";
    else if (part.startsWith("{") && part.endsWith("}")) body += `(?:${part.slice(1, -1).split("|").map(escape).join("|")})`;
    else body += escape(part);
  }
  return new RegExp(`^${body}$`);
}

/** The sentence with the answer's choices made, so a synthetic probe reads as a real one would. */
function concreteSentence(text: string): string {
  return text
    .split(/(#|\{[^}]*\})/)
    .map((part) =>
      part === "#" ? "1" : part.startsWith("{") && part.endsWith("}") ? part.slice(1, -1).split("|")[0]! : part,
    )
    .join("");
}


/**
 * Words the frame is quoting rather than saying: a validator's line at the path that names the field,
 * and a declared field printed as the file declared it. They are outside the set because the frame
 * carries them as given, and other rows hold what the answer may say.
 */
function answerEcho(text: string): boolean {
  return /^\$\{[^}]*(?:path|key)[^}]*\}(?::| )/.test(text) || /^[^\s:]+: /.test(text);
}

/**
 * The prose in `src/editor` that is not the frame speaking to a person, each with the reason it is
 * exempt. The list is short on purpose and every entry is checked against the sources below, so a
 * sentence cannot be quietly added here to dodge the set: a decoder's throw reaches the decoder's
 * caller, which draws its own reason (D62), and never reaches a page.
 */
const NOT_THE_FRAME_SPEAKING: readonly { readonly from: string; readonly because: string }[] = [
  { from: "the team viewer needs a custom editor frame: orca.document is absent", because: "thrown at construction, and the page shows its own reason" },
  { from: "members.${index} is not an object", because: "a decoder's throw, printed by nobody: the viewer heads a refused file with its own sentence" },
  { from: "badge badge-${badge.tone}", because: "a class name assembled for the stylesheet, never a sentence anyone reads" },
  { from: "${key} ${key in object ? textValue(object[key]) : NOT_SAID}", because: "prints what the file declared, which is the answer's text, not the frame's" },
];


const APPROVED = new Set(FRAME_SENTENCES.map((sentence) => sentence.text));


/**
 * What a reading owes, read the two ways the ruling splits it: the claim is a contract in words, so
 * the headline must be one of the approved sentences, matched whole and verbatim, which is what a
 * regex over the facts could not do - `The file never loads as a team` satisfies /loads as a team/
 * and passed for it. The numbers are behaviour, so the digits are compared with the length of the
 * lists the test itself counted, never written into the expectation.
 */
function assertHeadlineEstablishes(
  headline: string,
  expected: { readonly reading: string; readonly counts: readonly number[] },
): void {
  assert.ok(APPROVED.has(expected.reading), `the test names a reading that is not an approved frame sentence: ${expected.reading}`);
  assert.match(headline, approvedPattern(expected.reading), `the headline is not, word for word, the reading it claims to be: ${headline}`);
  markDrawn(expected.reading, "a reading this file asserts, not one the sweep drew");
  assert.deepEqual(
    headline.match(/\d+/g) ?? [],
    expected.counts.map(String),
    `the numbers in the headline are the counts it numbers (${expected.counts.join(", ") || "none"}): ${headline}`,
  );
}

/** Which sentence has been drawn or asserted, and where: the coverage the closed set is checked against. */
const DRAWN = new Map<string, string[]>();

function markDrawn(text: string, where: string): void {
  DRAWN.set(text, [...(DRAWN.get(text) ?? []), where]);
}

/** One leaf of a drawn page: the element that speaks and the words it speaks. */
type DrawnLeaf = { readonly tag: string; readonly className: string; readonly text: string };

/** Every leaf the mounted frame holds, in document order: all the words a person can read. */
function drawnLeaves(root: FakeElement): DrawnLeaf[] {
  return [root, ...descendants(root)]
    .filter((node) => node.children.length === 0)
    .map((node) => ({ tag: node.tag, className: node.className, text: node.textContent.trim() }))
    .filter((leaf) => leaf.text !== "");
}
/**
 * Whose voice a word on the page is.
 *
 * Three voices speak on this screen and only one of them is the frame. The file speaks its own text:
 * names, descriptions, and the values a field carries, printed as bytes when the schema would have
 * refused them. The rules speak what the validator raised, at the path they raised it at, and the
 * frame only carries those words across. Everything else is the frame speaking, and every word the
 * frame speaks has to be a word it owns - including the words it reaches for when the file said
 * nothing, which are the frame's sentences and not the file's silence.
 *
 * Two boundaries are named because they are the ones a reader would otherwise assume away. A rule's
 * message is the rules' claim about the file: what it may say is held by `tests/state-table.ts` and
 * by `CLAIMS`, not by this set. And a value the schema would have refused is printed as the bytes the
 * file holds, so the frame contributes no word to it at all.
 */
function speakerOf(leaf: DrawnLeaf, fileText: ReadonlySet<string>): "frame" | "file" | "rules" {
  // The frame only ever prints a rule's line at the path the rule named, so a `li` that is not of
  // that shape is the frame putting a sentence where a rule's line belongs.
  if (leaf.tag === "li") {
    // The path grammar is the validator's own: lowercase words joined by dots, an entry of the file
    // or one of its keys. A sentence the frame invented cannot be parked in a card by inventing a
    // prefix no rule could have raised.
    return /^[a-z]\w*(?:\.\w+)*: \S/.test(leaf.text) ? "rules" : "frame";
  }
  if (leaf.className === "member-name" && fileText.has(leaf.text)) return "file";
  return "frame";
}

/** Whether a value prints as the file's own bytes rather than as a word anybody chose. */
function bytesOfTheFile(part: string): boolean {
  if (part.startsWith("[") || part.startsWith("{")) return true;
  try {
    JSON.parse(part);
    return true;
  } catch {
    return false;
  }
}

/**
 * A field's value, taken apart into the words it is built from.
 *
 * A value is the file's text, or the file's bytes spelled as JSON, or one of the frame's own words
 * for a file that said nothing - and a fallback line is all three at once, with the frame's key words
 * (`agent`, `model`, `effort`, `when`) in front of what the file carried. Each piece is therefore
 * judged on its own: the file's text is accepted as the file's, a word the frame owns is accepted
 * against the set, and anything else comes back unnamed for the test to fail on. This is where a
 * claim hides that no page-level match would catch: a sentence riding the words the frame says when
 * a key is missing is the frame's sentence, and it has to be approved like any other.
 */
function valueAtoms(text: string, fileText: ReadonlySet<string>): { readonly owned: string[]; readonly unnamed: string[] } {
  const owned: string[] = [];
  const unnamed: string[] = [];
  const spoken = (word: string): boolean => FRAME_SENTENCES.some((sentence) => approvedPattern(sentence.text).test(word));
  const walk = (part: string): void => {
    if (fileText.has(part)) return;
    if (spoken(part)) {
      owned.push(part);
      return;
    }
    if (bytesOfTheFile(part)) return;
    for (const key of FALLBACK_KEYS) {
      if (part.startsWith(`${key} `)) {
        // The key's word is the frame's, not the file's: the file wrote `fallback`, not `when`.
        if (spoken(key)) owned.push(key);
        else unnamed.push(key);
        walk(part.slice(key.length + 1));
        return;
      }
    }
    if (part.includes(", ") || part.includes("; ")) {
      (part.includes(", ") ? part.split(", ") : part.split("; ")).forEach(walk);
      return;
    }
    unnamed.push(part);
  };
  walk(text);
  return { owned, unnamed };
}

/** Every module the frame reads its words from: its own directory, and what it imports from `src`. */
function frameReadFiles(): string[] {
  const seen = new Set<string>();
  const queue = frameSourceFiles();
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { specifier } of importedModules(file, readFileSync(join(repoRoot, file), "utf8"))) {
      if (!specifier.startsWith(".")) continue;
      // A relative specifier is relative to the file that wrote it, not to the directory the walk
      // happens to be standing in: getting that wrong drops every shared module silently.
      const resolved = relative(repoRoot, resolve(dirname(join(repoRoot, file)), specifier));
      if (existsSync(join(repoRoot, resolved))) queue.push(resolved);
    }
  }
  const read = [...seen].filter((file) => file.startsWith("src/shared/"));
  assert.ok(read.includes("src/shared/badges.ts"), "the frame's imports did not reach the badge vocabulary it wears");
  return [...seen].sort();
}




test("every word the frame draws is one of the words the frame owns", async () => {
  // The set is a claim about the drawing, so it is checked against the drawing. Every leaf of the
  // mounted frame is walked and judged by whose voice it is: the file's own text, a rule's line at
  // the path the rule named, or the frame speaking. A word the frame speaks that the set does not
  // carry fails, named by the element that shows it - which is how a card heading, a kind of node no
  // earlier version of this test looked at, carried `so the file is fine` for a whole round.
  let spoken = 0;
  for (const group of viewerGroups()) {
    const id = `${group.surface}/${group.rendering}`;
    // Whose voice a word is depends on the file this page was mounted from, so the set of the file's
    // own text is read off that fixture and not off a guess about what fixtures exist.
    const fileText = new Set(ownValues(viewerFixture(group.surface, group.rendering)));
    const leaves = await drawGroup(group.surface, group.rendering, (root) => drawnLeaves(root));
    // A page that drew nothing would let the loop below pass without judging a word. The refused page
    // is short on purpose - a heading, the reason, one sentence - so the floor is low and the total is
    // what carries the weight.
    assert.ok(leaves.length > 2, `${id} drew ${String(leaves.length)} words, too few to be a page at all`);
    for (const leaf of leaves) {
      if (leaf.tag === "dd" && leaf.className === "field-value") {
        // A field's value is the file's text, the file's bytes, or the frame's own words for a file
        // that said nothing. Each piece is judged on its own, and a piece that is none of the three is
        // the frame saying something nobody approved: this is where a claim rode for a round, because
        // the words printed for a missing key were treated as the file's silence instead of the
        // frame's sentences.
        const atoms = valueAtoms(leaf.text, fileText);
        assert.deepEqual(
          atoms.unnamed,
          [],
          `${id} prints ${JSON.stringify(atoms.unnamed.join("; "))} in a field value, which is neither the file's text nor a word the frame owns`,
        );
        spoken += atoms.owned.length;
        for (const word of atoms.owned) markDrawn(word, id);
        continue;
      }
      const voice = speakerOf(leaf, fileText);
      // These shapes are the frame's own writing, whatever words they hold. A leaf of one of these
      // shapes classified as somebody else's voice means the classification, not the page, is wrong.
      const frameShaped =
        (["h1", "h2", "dt", "button"].includes(leaf.tag) && leaf.className !== "member-name") ||
        leaf.className.startsWith("badge") ||
        ["headline", "card-empty", "empty"].includes(leaf.className);
      assert.ok(
        !frameShaped || voice === "frame",
        `${id} heard <${leaf.tag} class="${leaf.className}"> as ${voice}, and that shape is always the frame speaking: ${leaf.text}`,
      );
      if (voice !== "frame") continue;
      spoken += 1;
      const matched = FRAME_SENTENCES.filter((sentence) => approvedPattern(sentence.text).test(leaf.text));
      assert.ok(
        matched.length > 0,
        `${id} shows words the frame does not own, in <${leaf.tag} class="${leaf.className}">: ${leaf.text}`,
      );
      for (const sentence of matched) {
        markDrawn(sentence.text, id);
      }
    }
  }
  // A walk that classified everything away would pass the loop above, so the walk's own yield is held
  // to a floor: the pages say a great many words that belong to the frame.
  assert.ok(spoken > 60, `the walk found ${String(spoken)} frame words, too few to mean the pages were read`);

  // The other direction, because a set that only forbids can also be quietly shrunk. An approved word
  // nothing draws is watched by nothing but the reading over the sources, and a word marked as such
  // while a page does draw it is a mark that has gone stale - which is how a decision came to justify
  // the sources with a reason that was not true. Words a test above asserts, rather than a page draws,
  // are recorded by that assertion and count as drawn.
  const unseen: string[] = [];
  const staleMarks: string[] = [];
  for (const sentence of FRAME_SENTENCES) {
    const seen = DRAWN.get(sentence.text) ?? [];
    if (sentence.undrawn !== undefined) {
      assert.ok(sentence.undrawn.length > 20, `${sentence.text} is marked undrawn with no reason given`);
      if (seen.length > 0) staleMarks.push(`${sentence.text} <- ${seen.join(", ")}`);
    } else if (seen.length === 0) {
      unseen.push(sentence.text);
    }
  }
  assert.deepEqual(unseen, [], "approved words nothing draws (mark them undrawn and name what watches them):");
  assert.deepEqual(staleMarks, [], "words marked undrawn that something does draw (unmark them):");
});

/** Every source the frame is built from, read off the tree instead of from a list someone keeps. */
function frameSourceFiles(): string[] {
  const under = (dir: string): string[] =>
    readdirSync(join(repoRoot, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? under(`${dir}/${entry.name}`)
        : /\.(?:ts|tsx)$/.test(entry.name)
          ? [`${dir}/${entry.name}`]
          : [],
    );
  const listed = under("src/editor");
  assert.ok(listed.length > 0, "the frame's own directory yielded no sources to read");
  return listed.sort();
}

test("every sentence in the frame's sources is in the closed set, and every sentence in the set is in the sources", () => {
  // The other direction, and the reason the set is read off the sources as well as off the pages: a
  // page only shows what a state happens to draw. Three of the eleven sentences are reached by no
  // state this suite can mount, and this test is the only thing that watches them. The set and the
  // sources have to account for each other, so a sentence added to a source, or dropped from one,
  // has to be said for out loud.
  const literals = new Set<string>();
  for (const file of frameSourceFiles()) {
    const code = readFileSync(join(repoRoot, file), "utf8")
      .split(/\r?\n/)
      .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line))
      .map((line) => line.replace(/\/\/.*$/, ""))
      .join("\n");
    for (const literal of code.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? []) {
      const spoken = literal.slice(1, -1);
      if (/[.!?]/.test(spoken) && /\s/.test(spoken)) literals.add(spoken);
    }
  }
  const frameProseInSources = [...literals].filter((spoken) => !answerEcho(spoken));
  assert.ok(frameProseInSources.length >= 14, `the sources yielded ${String(frameProseInSources.length)} sentences, too few to mean they were read`);
  const excused = new Set(NOT_THE_FRAME_SPEAKING.map((entry) => entry.from));
  for (const spoken of frameProseInSources) {
    if (excused.has(spoken)) continue;
    assert.ok(FRAME_SENTENCES.some((sentence) => sentence.from === spoken), `no approved word is written this way in the sources: ${spoken}`);
  }
  // The other direction reads further than the first. A word the frame wears can live in the shared
  // vocabulary - the badge table, the words a default prints - and those modules are held by the
  // pages that wear the word and by `tests/badges.test.ts`, not by the sweep above; but an approved
  // word that has stopped being a literal anywhere the frame reads is an approval of a sentence that
  // no longer exists, so it is checked against everything the frame imports.
  const readLiterals = new Set<string>();
  for (const file of frameReadFiles()) {
    const code = readFileSync(join(repoRoot, file), "utf8")
      .split(/\r?\n/)
      .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line))
      .map((line) => line.replace(/\/\/.*$/, ""))
      .join("\n");
    for (const literal of code.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g) ?? []) {
      readLiterals.add(literal.slice(1, -1));
    }
  }
  for (const sentence of FRAME_SENTENCES) {
    assert.ok(readLiterals.has(sentence.from), `an approved word is not a word in the sources any more: ${sentence.from}`);
  }
  // The exemptions are data with a reason attached, and they are checked too: an excuse nobody needs
  // is deleted rather than left standing to cover whatever sentence arrives next under its name.
  for (const entry of NOT_THE_FRAME_SPEAKING) {
    assert.ok(entry.because.length > 20, `${entry.from} is exempt with no real reason given`);
    assert.ok(readLiterals.has(entry.from), `exempt although it is no longer in the sources: ${entry.from}`);
  }
  // The set holds the frame's whole vocabulary, and eleven of those words make a claim about the file.
  // The claims are counted because a decision that justified reading the sources counted ten of them
  // and was wrong about which sentences needed reading at all.
  assert.equal(FRAME_SENTENCES.length, 62, "the frame has sixty-two words of its own; add one, delete one, and say so here");
  assert.equal(
    FRAME_SENTENCES.filter((sentence) => sentence.negations !== undefined).length,
    16,
    "sixteen of them claim something - that a file loads, that a value was checked, that a card has nothing in it - and each owes its opposite to the probe below",
  );
});
test("no sentence becomes the frame's by negating or reassuring its way in", () => {
  // The two probes that were green, made permanent and applied to all eleven instead of to whichever
  // sentence a reviewer chose. Each approved sentence is first shown to match itself, so the probe
  // below cannot pass by matching nothing, and then shown to reject its own opposite and the clause
  // that flatters the file - by structure, whatever the flattering word turns out to be.
  const NEGATIONS = ["never ", "not ", "no "] as const;
  const FLATTERY = ["so the file is clean.", "it is sound.", "all good.", "error-free.", "as expected.", "in order.", "valid.", "intact."] as const;
  for (const sentence of FRAME_SENTENCES) {
    const spoken = concreteSentence(sentence.text);
    assert.ok(
      FRAME_SENTENCES.some((s) => approvedPattern(s.text).test(spoken)),
      `the closed set does not even accept its own sentence, so the probes below prove nothing: ${sentence.text}`,
    );
    for (const clause of FLATTERY) {
      assert.equal(
        FRAME_SENTENCES.some((s) => approvedPattern(s.text).test(`${spoken} ${clause}`)),
        false,
        `a sentence grows a bill of health and stays approved: ${spoken} ${clause}`,
      );
    }
    for (const negation of sentence.negations ?? []) {
      const turned = concreteSentence(negation);
      assert.equal(
        FRAME_SENTENCES.some((s) => approvedPattern(s.text).test(turned)),
        false,
        `the opposite of a reading is accepted as that reading: ${turned}`,
      );
    }
    // Negation does not need a reviewer's good wording to be caught: a particle dropped anywhere in
    // the sentence has to land it outside the set.
    const words = spoken.split(" ");
    for (const particle of NEGATIONS) {
      for (let at = 0; at < words.length; at += 1) {
        const word = words[at]!;
        const candidate = [...words.slice(0, at), particle + word, ...words.slice(at + 1)].join(" ");
        assert.equal(
          FRAME_SENTENCES.some((s) => approvedPattern(s.text).test(candidate)),
          false,
          `a negated sentence is still approved as ${sentence.text}: ${candidate}`,
        );
      }
    }
  }
});

test("no comment in the editor's sources is left hanging over nothing", () => {
  // A doc comment is a promise about the declaration under it. When a move takes the declaration and
  // leaves the comment behind, the next reader is told about a thing that is not in the file, and it
  // reads as documentation rather than as litter: the badge table's move to `src/shared/badges.ts`
  // left the slots' comment over an empty line exactly this way. Two comments over one declaration is
  // the same defect with one of them stale, so the line after a block is required to be a declaration.
  const sources = readdirSync(join(repoRoot, "src/editor")).filter((name) => /\.(?:ts|tsx)$/.test(name)).sort();
  assert.ok(sources.length > 0, "the editor directory has sources to read");
  for (const name of sources) {
    const lines = readFileSync(join(repoRoot, "src/editor", name), "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      if (!/^\s*\/\*\*/.test(line)) return;
      let end = index;
      while (end < lines.length && !lines[end]?.includes("*/")) end += 1;
      const next = (lines[end + 1] ?? "").trim();
      assert.notEqual(next, "", `${name}:${String(index + 1)}: a doc comment with nothing under it`);
      assert.doesNotMatch(next, /^\/\//, `${name}:${String(index + 1)}: a doc comment describing a comment`);
      assert.doesNotMatch(next, /^\/\*/, `${name}:${String(index + 1)}: two doc comments over one declaration`);
    });
  }
});


test("the frame never speaks of a save, in any state", async () => {
  // The frame is a viewer (D54): it holds no edit, no draft and no write, so a sentence about a
  // save describes an act nobody here can perform or withhold. "Nothing the rules reported stops a
  // save" read that way over a file whose entries came from a layer that never refuses anything,
  // which is the phantom the owner asked for removed. What refuses is the shape rules, and what
  // writes is the owner's agent through `orca-ide plugin team set`.
  for (const group of viewerGroups()) {
    const drawn = await drawGroup(group.surface, group.rendering, (root) => drawnEntry(root, group.surface));
    // The author's own words are the file's, not the frame's, so they come out before the scan.
    const spoken = fileValues().reduce((page, value) => page.split(value).join(" "), drawn.page);
    assert.match(spoken, /\S/, `${group.surface}/${group.rendering} drew nothing, which would let any word pass`);
    assert.doesNotMatch(spoken, /\bsav(e|ed|es|ing)\b/i, `${group.surface}/${group.rendering} speaks of a save the frame cannot make or withhold`);
  }
});

test("the refused fixture is the file the refused rows describe", () => {
  // The rows fix the three sentences, so the fixture has to be the file that earns them. A fixture
  // that stopped breaking the key the sentences name would leave the rows asserting a refusal
  // nobody produced, and a fixture emptied of its values would let a leaked field pass unseen.
  for (const surface of ["profile", "lead"] as const) {
    const text = viewerText(surface, "refused");
    assert.ok(
      text.includes('"team": "not an object"'),
      `${surface}: the refused fixture no longer breaks the key the rows name`,
    );
    assert.ok(
      text.includes(VIEWER_VALUES[surface].agent) && text.includes(VIEWER_VALUES[surface].model),
      `${surface}: the refused fixture carries the file's own values, so a leak is something the rows can see`,
    );
    assert.match(
      VIEWER_REFUSAL.headline,
      /^This file is not shown as a team\. Ask your agent to fix the file; it is left exactly as it is\.$/,
      "one sentence about what happened to the file, one about who can act on it",
    );
    assert.ok(
      !VIEWER_REFUSAL.headline.includes(VIEWER_REFUSAL.reason),
      "and the headline does not restate the decoder, whose exact words belong on the card",
    );
    assert.ok(
      VIEWER_REFUSAL.problem.endsWith(VIEWER_REFUSAL.reason) &&
        VIEWER_REFUSAL.problem.includes(VIEWER_REFUSAL.key),
      "while the card line carries the decoder's words, at the path that names the key an agent has to fix",
    );
  }
});

test("a slot the file filled with spaces is what the file holds, not a key it never wrote", async () => {
  // The viewer reports the bytes; the lead is the surface where a spaced slot arrives as
  // no value at all. Both are true and neither is stated on the wrong page.
  const team = teamOf(["Engineer"]);
  team.members[0].agent = "   ";
  team.members[0].model = " ";
  const editorHost = mockEditorHost({ text: textOf(team) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();
      const fields = fieldsOf(memberRows(root)[0] as FakeElement);
      assert.equal(fields.Agent, FILE_SAYS_BLANK, "the file carries the key and holds nothing in it");
      assert.equal(fields.Model, FILE_SAYS_BLANK);
      assert.notEqual(fields.Agent, NOT_SAID, "and that is not the same sentence as a missing key");
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("a value the schema would refuse prints the file's own bytes", async () => {
  // The viewer has not validated the file, and a field it cannot type-check has one honest
  // rendering left: what is written there. The validator's line under the row calls it bad.
  const team = teamOf(["Engineer"]) as unknown as TeamFile;
  (team.members[0] as unknown as Record<string, unknown>).folders = "docs/";
  (team.members[0] as unknown as Record<string, unknown>).writes = "yes";
  const editorHost = mockEditorHost({ text: textOf(team) });
  const stored = new Map<string, unknown>();
  try {
    await withDom(async (root) => {
      const editor = startTeamViewer(editorFrame(editorHost, stored), { mount: root as never });
      await editor.viewer.ready();
      await settle();
      const fields = fieldsOf(memberRows(root)[0] as FakeElement);
      assert.equal(fields.Folders, '"docs/"', "the file's own text, quotes and all");
      assert.equal(fields.Writes, '"yes"');
      editor.dispose();
    });
  } finally {
    editorHost.dispose();
  }
});

test("the lead has no whenToUse, and the frame prints no such field", async () => {
  // `leadSchema` declares the key as `never` so it can be refused by name; a viewer that
  // drew the field anyway would be offering a slot that can only ever hold an error.
  const drawn = await drawGroup("lead", "present", (root) => drawnEntry(root, "lead"));
  assert.ok(!drawn.labels.includes("When to use"), "a lead is never chosen by itself");
});

test("the defaults the frame prints are the ones the plugin applies", async () => {
  // Not "the constant equals `auto`", which passes after a drift. The same file is read by
  // the worker's own answer, and the frame's sentence has to name the value that answer
  // settled on; where the answer leaves the field silent, the schema's constant is the one
  // authority for it, and the frame prints that same constant's word.
  const tree = tempTree("agent-profiles-editor-defaults-");
  try {
    const path = tree.write("defaults.team.json", viewerText("lead", "default"));
    const deps = { env: { [TEAM_FILE_ENVIRONMENT_VARIABLE]: path }, cwd: tree.dir, selfDir: join(tree.dir, "plugin-self"), readFs: nodeReadFs };
    const answer = teamAnswer(deps);
    assert.equal(answer.state, "team", "the fixture is a team the loader accepts");
    if (answer.state !== "team") return;
    const member = answer.members[0];
    assert.ok(member !== undefined, "the answer carries the member the frame is drawing");
    const profileFields = await drawGroup("profile", "default", (root) => drawnEntry(root, "profile"));
    const leadFields = await drawGroup("lead", "default", (root) => drawnEntry(root, "lead"));
    assert.equal(
      profileFields.fields.Selectable,
      // Read off the constant and the sentence, not off the answer: a fixture that let the answer
      // invent `auto` would let a frame print an invented word back and call the two agreed.
      `${SELECTION_DEFAULT} (the default: ${NOT_SAID})`,
      "the frame names the schema's own constant and says the file never chose it",
    );
    assert.equal(
      profileFields.fields.Enabled,
      `${member?.enabled === true ? "enabled" : "disabled"} (the default: ${NOT_SAID})`,
      "and the enabled bit the worker's answer settled on",
    );
    assert.equal(member?.selection, undefined, "the answer carries the file's silence about `selection`, which is the fact the frame turns into the labelled default");
    assert.equal(
      leadFields.fields["Dispatch skill"],
      `${DISPATCH_SKILL_DEFAULT ? "enabled" : "disabled"} (the default: ${NOT_SAID})`,
      "so the frame names the schema's default and says where it came from",
    );
    assert.equal(answer.leadProfile.projectMode, undefined, "and the same for the project mode");
    assert.equal(
      leadFields.fields["Project mode"],
      `${PROJECT_MODE_DEFAULT} (the default: ${NOT_SAID})`,
    );
    assert.equal(MEMBER_ENABLED_DEFAULT, true, "the enabled default is the schema's, not the frame's");
  } finally {
    tree.remove();
  }
});

/** The values the schema decides, which only `src/shared/defaults.ts` may spell. */
const SHARED_DEFAULT_VALUES: readonly string[] = [
  SELECTION_DEFAULT,
  "named-only",
  PROJECT_MODE_DEFAULT,
  "local-merge",
  "read-only",
];

/** The constants `src/shared/defaults.ts` exports those values from. */
const SHARED_DEFAULT_NAMES: readonly string[] = [
  "SELECTION_DEFAULT",
  "MEMBER_ENABLED_DEFAULT",
  "DISPATCH_SKILL_DEFAULT",
  "PROJECT_MODE_DEFAULT",
];

/**
 * The string literals a source file contains, with the line each sits on, as the TypeScript parser
 * reads them - including a value assembled out of literals, which is how `"au" + "to"` and
 * `["au","to"].join("")` reach a page.
 *
 * The ban below refuses a second owner of a default, so it has to see every way a value can be
 * spelled: single, double and backtick quotes, a sum of literals, and an array joined with `join`.
 * Deciding that from text means writing a parser, and a hand-written one drifts quietly: an earlier
 * version lost sync on an interpolated template and stopped reading the rest of the file, so a
 * default planted at its foot went unnoticed. The tokens come from the TypeScript parser instead,
 * which also keeps comments and regular expressions out of the answer.
 */
function stringConstants(path: string, source: string): { value: string; line: number; inType: boolean }[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const lineOf = (node: ts.Node): number => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const list = (node: ts.Node): string[] | undefined =>
    ts.isArrayLiteralExpression(node)
      ? node.elements.every((element) => ts.isStringLiteral(element))
        ? node.elements.map((element) => (element as ts.StringLiteral).text)
        : undefined
      : undefined;
  /** The value an expression holds when it is built from literals alone. */
  const constant = (node: ts.Node): string | undefined => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isParenthesizedExpression(node)) return constant(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = constant(node.left);
      const right = constant(node.right);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "join"
    ) {
      const parts = list(node.expression.expression);
      const separator = node.arguments[0] === undefined ? undefined : constant(node.arguments[0] as ts.Node);
      return parts === undefined || separator === undefined ? undefined : parts.join(separator);
    }
    return undefined;
  };
  const found: { value: string; line: number; inType: boolean }[] = [];
  const walk = (node: ts.Node, inType: boolean): void => {
    const here = inType || ts.isTypeNode(node);
    const value = constant(node);
    if (value !== undefined) found.push({ value, line: lineOf(node), inType: here });
    ts.forEachChild(node, (child) => walk(child, here));
  };
  ts.forEachChild(file, (child) => walk(child, false));
  return found;
}

/** The line on which a source spells `value` as text of its own. */
function spelledOnLine(path: string, source: string, value: string): number | undefined {
  return stringConstants(path, source).find((literal) => literal.value === value)?.line;
}

/**
 * The fields a source settles with `??`, and what it settles each one with. A default can be owned
 * by the expression that settles a field as much as by a literal, so this is read off the tree: the
 * value has to be an identifier naming a constant, not text or a computation.
 */
function settledFields(path: string, source: string): { field: string; with: string; constant: string | undefined; line: number }[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const lineOf = (node: ts.Node): number => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const found: { field: string; with: string; constant: string | undefined; line: number }[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      const settled = ts.isPropertyAccessExpression(node.left) ? node.left.name.text : undefined;
      if (settled !== undefined) {
        found.push({
          field: settled,
          with: node.right.getText(file),
          constant: ts.isIdentifier(node.right) ? node.right.text : undefined,
          line: lineOf(node),
        });
      }
    }
    ts.forEachChild(node, walk);
  };
  ts.forEachChild(file, walk);
  return found;
}

/**
 * The default sentences the frame's specs build, each with what it is built from: `defaulted(
 * SELECTION_DEFAULT)` names a constant, and anything else owns the value itself.
 */
function printedDefaults(path: string, source: string): { built: string; from: string | undefined; line: number }[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const lineOf = (node: ts.Node): number => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const found: { built: string; from: string | undefined; line: number }[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === "defaultText") {
      const value = node.initializer;
      const call = ts.isCallExpression(value) && ts.isIdentifier(value.expression) ? value.expression.text : undefined;
      const argument =
        ts.isCallExpression(value) && value.arguments[0] !== undefined && ts.isIdentifier(value.arguments[0])
          ? value.arguments[0].text
          : undefined;
      found.push({ built: value.getText(file), from: call === "defaulted" ? argument : undefined, line: lineOf(node) });
    }
    ts.forEachChild(node, walk);
  };
  ts.forEachChild(file, walk);
  return found;
}

/** The trees that print or settle a default, and so may not own one. */
const DEFAULT_SCANNED_DIRS: readonly string[] = [
  "src/editor",
  "src/cli",
  "src/worker",
  "src/mcp-server",
];

/**
 * Where a default is settled rather than printed: the field the surface answers for, and the
 * constant that alone may decide it. A field listed here has to be settled somewhere in the file,
 * so deleting the settle is not an escape either.
 */
const DEFAULT_SETTLE_SITES: readonly { readonly file: string; readonly fields: readonly string[] }[] = [
  // The worker settles `enabled` because the roster's toggle needs a boolean. It does not settle
  // `selection`: the answer carries the file's silence and the surface prints the labelled default,
  // so there is no settle here for this inventory to hold. The MCP server does settle it, because a
  // tool answer is what an agent dispatches on and has to name one value.
  { file: "src/worker/main.ts", fields: ["enabled"] },
  { file: "src/mcp-server/server.ts", fields: ["selection"] },
];

/**
 * The files under `src/shared/` that may hold one of the five values as text, each with the positions
 * it may sit in and the reason it is there. The line is not which directory a file sits in, it is what
 * the text is for: settling a value, or naming the vocabulary. `defaults.ts` is the home of the values;
 * `presets.ts` holds a value a starter team's author chose, which is a decision and not a default;
 * `protocol.ts` names the vocabulary in the answer's type, which is erased at run time. The test
 * refuses a speller this list does not name, and refuses a listing whose file has stopped spelling, so
 * an exemption cannot be added without a reason and cannot outlive the one it was written for.
 */
const SHARED_SPELLING_EXEMPTIONS: readonly {
  readonly file: string;
  readonly positions: "any" | "type";
  readonly because: string;
}[] = [
  { file: "src/shared/defaults.ts", positions: "any", because: "it is the one home of the values" },
  {
    file: "src/shared/presets.ts",
    positions: "any",
    because: "a starter team's author chose it, so it is a value and not a default",
  },
];

test("every default the plugin prints comes from one module, and no surface names one of them itself", () => {
  // The frame may render a default; it may not own one. Each of the four lives in
  // `src/shared/defaults.ts`, the schema builds its enum from the same tuple, and the four trees
  // that print or settle a default - the frame, the CLI, the worker's answer, and the MCP server
  // that answers for a profile - read them from there. A hand-written default is behaviourally
  // invisible until the constant moves and one surface does not, and a default the MCP server
  // invents is one an agent dispatches on, which is the same reasoning that put the worker's two
  // lines in defaults.ts.
  const scannedSources = DEFAULT_SCANNED_DIRS.flatMap((dir) =>
    readdirSync(`${repoRoot}/${dir}`)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => [`${dir}/${name}`, readFileSync(`${repoRoot}/${dir}/${name}`, "utf8")] as const),
  );
  assert.ok(
    scannedSources.length >= 8,
    `the ban reads ${String(scannedSources.length)} sources across ${DEFAULT_SCANNED_DIRS.join(", ")}; it has stopped finding the surfaces it is meant to cover`,
  );
  for (const [name, source] of scannedSources) {
    for (const value of SHARED_DEFAULT_VALUES) {
      const line = spelledOnLine(name, source, value);
      assert.equal(
        line,
        undefined,
        `${name}${line === undefined ? "" : `:${line}`} spells the default ${JSON.stringify(value)} as text of its own; the value lives in src/shared/defaults.ts`,
      );
    }
  }
  // Where a default is settled the tree is read directly, because a value assembled from parts or
  // imported from anywhere else reads correctly today and drifts the day the constant moves.
  for (const site of DEFAULT_SETTLE_SITES) {
    const source = readFileSync(`${repoRoot}/${site.file}`, "utf8");
    const settled = settledFields(site.file, source);
    for (const field of site.fields) {
      const withField = settled.filter((each) => each.field === field);
      assert.ok(
        withField.length > 0,
        `${site.file} no longer settles ${field} at all, so this ban no longer covers the value it answers with`,
      );
      for (const each of withField) {
        assert.ok(
          each.constant !== undefined && SHARED_DEFAULT_NAMES.includes(each.constant),
          `${site.file}:${String(each.line)} settles ${field} with ${each.with}; it must settle with a constant src/shared/defaults.ts exports`,
        );
      }
    }
  }
  // The frame's default sentences are read the same way: built by `defaulted(<constant>)`, never by
  // a value the spec holds itself.
  const declaredPath = "src/editor/declared-fields.ts";
  const printed = printedDefaults(declaredPath, readFileSync(`${repoRoot}/${declaredPath}`, "utf8"));
  assert.ok(printed.length > 0, `${declaredPath} prints no defaults, so this ban no longer covers the frame`);
  for (const each of printed) {
    assert.ok(
      each.from !== undefined && SHARED_DEFAULT_NAMES.includes(each.from),
      `${declaredPath}:${String(each.line)} builds its default sentence from ${each.built}; it must be \`defaulted(CONSTANT)\` naming a constant src/shared/defaults.ts exports`,
    );
  }
  const defaults = readFileSync(`${repoRoot}/src/shared/defaults.ts`, "utf8");
  for (const name of SHARED_DEFAULT_NAMES) {
    assert.match(defaults, new RegExp(`export const ${name}\\b`), `${name} is declared in defaults.ts`);
  }
  const fields = readFileSync(`${repoRoot}/src/editor/declared-fields.ts`, "utf8");
  assert.match(
    fields,
    /import \{[^}]*SELECTION_DEFAULT[^}]*\} from "\.\.\/shared\/defaults\.ts"/,
    "the renderer takes the default from defaults.ts rather than from anywhere else",
  );
  const mcp = readFileSync(`${repoRoot}/src/mcp-server/server.ts`, "utf8");
  assert.match(
    mcp,
    /import \{[^}]*SELECTION_DEFAULT[^}]*\} from "\.\.\/shared\/defaults\.ts"/,
    "the MCP server takes the selection default from defaults.ts, where every other surface reads it",
  );
  const schema = readFileSync(`${repoRoot}/src/shared/schema.ts`, "utf8");
  assert.match(schema, /z\.enum\(SELECTIONS\)/, "the schema builds its selection enum from the same tuple");
});

/** The modules a source file imports, as the parser reads the import statements. */
function importedModules(path: string, source: string): { specifier: string; line: number }[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const found: { specifier: string; line: number }[] = [];
  file.statements.forEach((statement) => {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      found.push({
        specifier: statement.moduleSpecifier.text,
        line: file.getLineAndCharacterOfPosition(statement.moduleSpecifier.getStart(file)).line + 1,
      });
    }
  });
  return found;
}

test("the frame reaches no worker module, so one screen cannot hold two answers", () => {
  // The frame's authority is the document and the worker's answer is the status surfaces'; the two
  // meet only in a test that reads one file through both. An import from `src/worker/` into the
  // frame would put the worker's settled values on the same page as the file's own bytes, which is
  // the drift the state table exists to prevent. The build would probably notice - the worker pulls
  // Node builtins into a browser bundle - but a rule this load-bearing is refused by name, in the
  // tree that owns it, rather than left to a bundle that happens to fail.
  for (const name of readdirSync(`${repoRoot}/src/editor`).filter((each) => each.endsWith(".ts"))) {
    const path = `src/editor/${name}`;
    const reached = importedModules(path, readFileSync(`${repoRoot}/${path}`, "utf8")).filter(
      (each) => each.specifier.includes("/worker/") || each.specifier.startsWith("../worker"),
    );
    assert.deepEqual(
      reached,
      [],
      `${path} imports ${reached.map((each) => `${each.specifier} at line ${String(each.line)}`).join(", ")}; the frame reads the document and the worker answers for status, and neither may reach the other`,
    );
  }
});

test("the rows speak to every field the schema declares, and to no field it does not", () => {
  // The test-side mirror of the build gate in `dev/check-scenarios.ts`: the schema is the
  // only thing that decides what a field is, so a field added there without a row fails
  // both, and a row left behind when a field goes fails this one.
  const declared = (shape: Record<string, unknown>, omit: readonly string[]): string[] =>
    Object.keys(shape)
      .filter((key) => !omit.includes(key))
      .map((key) => (key === "defaults" ? "defaults.projectMode" : key));
  const memberShape = (memberSchema as unknown as { shape: Record<string, unknown> }).shape;
  const leadShape = (leadSchema as unknown as { shape: Record<string, unknown> }).shape;
  assert.deepEqual(
    viewerFields("profile").sort(),
    declared(memberShape, []).sort(),
    "every member field has rows, and no row names a field the member schema does not have",
  );
  assert.deepEqual(
    viewerFields("lead").sort(),
    declared(leadShape, ["whenToUse"]).sort(),
    "every lead field has rows; the never-field `whenToUse` is held by its own test",
  );
  const ids = VIEWER_ROWS.map((row) => row.id);
  assert.equal(new Set(ids).size, ids.length, "no two rows share an id");
  for (const row of VIEWER_ROWS) {
    assert.ok(row.expect !== "", `${row.id} fixes no sentence`);
    for (const class_ of row.forbidden) {
      const words = CLAIMS[class_].words ?? [];
      for (const word of words) {
        assert.ok(
          !new RegExp(`\\b${word}\\b`, "i").test(row.expect),
          `${row.id} makes the ${class_} claim it forbids: ${row.expect}`,
        );
      }
    }
  }
});

test("the frame Orca loads contains none of the editor's old write path", () => {
  // The viewer's write path was deleted in S9. These are the names it was built from: a
  // bundle that grew one back would be a viewer that can write, whatever its code says.
  const html = readFileSync(`${repoRoot}/${EDITOR_OUT}`, "utf8");
  for (const name of [
    "mergeTeamWithAudit",
    "discardCost",
    "saveBlocked",
    "editMemberAt",
    "setMemberEnabledAt",
    "applyEdit",
  ]) {
    assert.ok(!html.includes(name), `the shipped frame still contains ${name}`);
  }

  // Inside `src/shared/` the question is what the text is for rather than where it sits. Nothing out
  // there may settle one of the five values, and only the three files listed above may spell one at
  // all - `protocol.ts` inside a type only. Both directions are checked: a speller with no listing
  // fails, and a listing whose file no longer spells one fails too, because an exemption nobody needs
  // is a hole with paperwork.
  const sharedSpellings = new Map<string, readonly { value: string; line: number }[]>();
  for (const name of readdirSync(`${repoRoot}/src/shared`).filter((each) => each.endsWith(".ts"))) {
    const path = `src/shared/${name}`;
    const spelled = stringConstants(path, readFileSync(`${repoRoot}/${path}`, "utf8")).filter(
      (literal) => SHARED_DEFAULT_VALUES.includes(literal.value),
    );
    if (spelled.length === 0) continue;
    sharedSpellings.set(path, spelled);
    const permit = SHARED_SPELLING_EXEMPTIONS.find((each) => each.file === path);
    assert.ok(
      permit !== undefined,
      `${path}:${String(spelled[0]?.line ?? 0)} spells the default ${JSON.stringify(spelled[0]?.value ?? "")} as text of its own; only the files listed in SHARED_SPELLING_EXEMPTIONS may, and each has to carry a reason`,
    );
    for (const literal of spelled) {
      assert.ok(
        permit !== undefined && (permit.positions === "any" || literal.inType),
        `${path}:${String(literal.line)} spells ${JSON.stringify(literal.value)} as a value rather than naming it inside a type; ${path} is listed ${
          permit === undefined ? "nowhere" : `for ${permit.positions} positions, because ${permit.because}`
        }`,
      );
    }
  }
  const unearned = SHARED_SPELLING_EXEMPTIONS.filter((each) => !sharedSpellings.has(each.file)).map(
    (each) => each.file,
  );
  assert.deepEqual(
    unearned,
    [],
    `this test exempts ${unearned.join(", ")} from the default ban and no file there spells one any more; drop the listing rather than keep an exemption nobody needs`,
  );
});

test("tone and counting are defined where they are defined, and not in the frame", () => {
  // The frame reads a team and says what the file says. A tone function or a counting loop
  // copied into it is the second voice that disagrees with the bar's own.
  const sources: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(`${repoRoot}/${dir}`, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(entry.name)) sources.push(path);
    }
  };
  walk("src");
  const definers = (name: string): string[] =>
    sources
      .filter((file) =>
        new RegExp(`^(?:export\\s+)?(?:async\\s+)?(?:function|const|type)\\s+${name}\\b`, "m").test(
          readFileSync(`${repoRoot}/${file}`, "utf8"),
        ),
      )
      .sort();
  assert.deepEqual(definers("statusTone"), ["src/shared/protocol.ts"], "one tone rule for every surface");
  assert.deepEqual(definers("CountedLines"), ["src/panel/panel.tsx"], "one list of counted lines");
  assert.deepEqual(definers("countedLines"), ["src/panel/panel.tsx"], "and one thing that builds it");
  assert.deepEqual(definers("headlineTone"), ["src/editor/team-editor.ts"], "the frame's own heading tone stays the frame's");
  assert.deepEqual(definers("declaredText"), ["src/editor/declared-fields.ts"], "one renderer of a declared field");
});
