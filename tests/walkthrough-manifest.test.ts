// What Orca is told about the team editor's files, read out of `orca-plugin.json`.
//
// The editor is a second view on a file's tab, reached through the host's view toggle. Two
// host facts make this manifest entry load-bearing, both read from the shipped 1.4.286 bundle
// rather than inferred:
//
//   - `out/shared/plugins/contributions/plugin-custom-editor-contribution.js` gives `priority`
//     the values `default` and `option`, where `default` "opens matching files in this editor"
//     and `option` "only offers it in the view toggle, so files open in Source". Files the host
//     opens itself (`.json`, `.ts`, `.md`, `.csv`, `.yaml`, lockfiles, `.env`) always behave as
//     `option`, but a longer suffix such as `.sketch.json` "is not one of them and opens by
//     default". `.team.json` is such a longer suffix, so a `default` here is what makes the
//     plugin decide, in every repository, that a team file is read in the plugin's frame rather
//     than in Source. `option` is the owner's ruling: the toggle offers Team, Source stays the
//     way the file opens, and the cost is one click per file. `D74` is that ruling on the record, and the
//     assertion below is its pin: the register, not this comment, holds why the code and the brief differ.
//   - `out/shared/plugins/contributions/plugin-file-match.js` is the one matcher the host's
//     file-openers and custom editors share: `filenames` are exact base names compared
//     case-insensitively and beat any extension; `extensions` are case-insensitive suffixes of
//     the lowercased base name, a longer suffix wins, and a file named only the suffix never
//     matches. `filenames` is schema-refused for `* ? / \ < > : " |`, so it cannot express
//     `*.team.json`, and an exact name entered there outranks the suffix match host-wide. The
//     selector that states the plugin's naming rule (`<team>.team.json`, brief 122) is
//     therefore the `extensions` suffix and nothing else.
//   - The `CustomEditorContribution` schema "must list at least one extension or file name", so
//     the entry keeps a selector rather than dropping it.
//
// `dev/browser-targets.ts` and `tests/team-editor.test.ts` both find the editor by the suffix it
// is contributed for, so `extensions` also has to hold `TEAM_FILE_SUFFIX` for the build to run at
// all; these tests say *why* it holds that one entry and nothing wider.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { TEAM_FILE_SUFFIX } from "../src/shared/paths.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** The editor's own manifest entry, and the shape this file reads off it. */
type CustomEditor = {
  id?: unknown;
  title?: unknown;
  entry?: unknown;
  priority?: unknown;
  extensions?: unknown;
  filenames?: unknown;
};

function manifest(): { contributes?: { customEditors?: CustomEditor[] } } {
  return JSON.parse(readFileSync(`${repoRoot}/orca-plugin.json`, "utf8"));
}

/** The contributed team editor, found the way the build finds it: by the suffix it serves. */
function teamEditor(): CustomEditor {
  const editors = manifest().contributes?.customEditors ?? [];
  const editor = editors.find(
    (each) => Array.isArray(each.extensions) && each.extensions.includes(TEAM_FILE_SUFFIX),
  );
  assert.ok(editor !== undefined, `orca-plugin.json contributes no custom editor for ${TEAM_FILE_SUFFIX}`);
  return editor;
}

/**
 * The host's matcher, transcribed from `plugin-file-match.js` in the shipped 1.4.286 bundle.
 *
 * It is here so the selector is tested the way Orca applies it instead of the way the manifest
 * looks: `filenames` compare whole lowercased base names, `extensions` are suffixes of that same
 * name, a file named only the suffix matches nothing, and an exact name outranks every suffix.
 */
function hostMatches(baseName: string, match: { filenames: readonly string[]; extensions: readonly string[] }): boolean {
  const name = baseName.toLowerCase();
  if (match.filenames.some((filename) => filename.toLowerCase() === name)) return true;
  return match.extensions.some(
    (listed) => name.length > listed.toLowerCase().length && name.endsWith(listed.toLowerCase()),
  );
}

/** The selector as the host would see it, with the schema's own `[]` defaults filled in. */
function selectorOf(editor: CustomEditor): { filenames: string[]; extensions: string[] } {
  const filenames = editor.filenames === undefined ? [] : editor.filenames;
  const extensions = editor.extensions === undefined ? [] : editor.extensions;
  assert.ok(Array.isArray(filenames) && filenames.every((each) => typeof each === "string"), "filenames is a list of strings");
  assert.ok(Array.isArray(extensions) && extensions.every((each) => typeof each === "string"), "extensions is a list of strings");
  return { filenames: filenames as string[], extensions: extensions as string[] };
}

test("the team editor is an opt-in view, not the way a team file opens", () => {
  // `option` is the owner's choice: the file opens in Source and the tab's view toggle offers
  // Team beside it, so the plugin never decides on a person's behalf, in any repository, how a
  // `*.team.json` file is read. `default` would, because `.team.json` is a longer suffix than
  // the `.json` family the host already opens itself, and the host documents such a suffix as
  // opening by default.
  assert.equal(teamEditor().priority, "option", "the Team view is offered in the tab's toggle rather than opened by default");
});

test("the team editor keeps exactly one selector, and it is the team-file suffix", () => {
  const editor = teamEditor();
  const selector = selectorOf(editor);
  // The host refuses an editor with neither field, so at least one must be listed.
  assert.ok(
    selector.extensions.length + selector.filenames.length > 0,
    "the host refuses a custom editor that lists neither extensions nor filenames",
  );
  assert.deepEqual(selector.extensions, [TEAM_FILE_SUFFIX], "the suffix alone states the `<team>.team.json` naming rule");
  // A name listed in `filenames` outranks every suffix match host-wide, so it is not a narrowing
  // of this selector: it is a second, wider one that would bind a file the naming rule refuses.
  assert.deepEqual(selector.filenames, [], "no exact file name is contributed, because a name beats every suffix match");
});

test("the contributed selector binds team files and refuses everybody else's JSON", () => {
  const selector = selectorOf(teamEditor());
  const teamFiles = [
    "good.team.json",
    "sparse.team.json",
    "SPARSE.TEAM.JSON",
    "release.team.json",
    "a.b.team.json",
    "sub/dir/nested.team.json",
  ];
  for (const path of teamFiles) {
    const base = path.split("/").at(-1) ?? path;
    assert.ok(hostMatches(base, selector), `${path} is a team file by the naming rule, so the toggle must be offered for it`);
  }
  // The finding this pins: a plugin must not put its editor in front of ordinary JSON in every
  // project. `package.json` and its relatives are the files a person actually opens.
  const others = [
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "config.json",
    "team.json",
    "teamjson",
    ".team.json",
    "member.json",
    "team.yaml",
  ];
  for (const path of others) {
    const base = path.split("/").at(-1) ?? path;
    assert.ok(
      !hostMatches(base, selector),
      `${path} is not a <team>.team.json file, so this plugin contributes no view for it`,
    );
  }
});

test("a widened selector is refused before it can reach a person's projects", () => {
  // The mutation this file exists for: one entry added to `extensions`, or one name added to
  // `filenames`, and the plugin is the default reader of files it has no business reading. Both
  // widenings are checked against the same matcher the host applies.
  const editor = teamEditor();
  const widened = { filenames: [], extensions: [...selectorOf(editor).extensions, ".json"] };
  assert.ok(
    hostMatches("package.json", widened),
    "this mutation has to be one the matcher accepts, or the guard beside it checks nothing",
  );
  assert.deepEqual(
    selectorOf(editor).extensions.filter((each) => each === ".json"),
    [],
    "the contributed selector must not list bare .json, which is every JSON file in every project",
  );

  const named = { filenames: ["package.json"], extensions: [] };
  assert.ok(
    hostMatches("package.json", named),
    "an exact name has to outrank the matcher, or the rule below it is untested",
  );
  assert.deepEqual(
    selectorOf(editor).filenames.filter((each) => !each.toLowerCase().endsWith(TEAM_FILE_SUFFIX)),
    [],
    "any exact name contributed would have to be a team file the naming rule already admits",
  );
});
