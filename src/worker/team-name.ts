// The team file a person's typed text asks for, where the text may be only a name.
//
// The owner's ask for S4 is one line: the panel should require only the team name, and the
// extension and the location should be derived and added. This file holds that derivation and
// nothing else, so every request that carries a box's text answers for one file the same way.
//
// A value with no "/" and no team file suffix is a name, and it stands for the one file
// `<home>/.agents/teams/<slug>.team.json`. The slug is `teamFileName`'s: the trimmed name in lower
// case, each run of characters outside a-z and 0-9 turned into one "-", and none at either end.
// Every other value is a path and keeps the rule it has today, which means `resolveTeamTarget` in
// `src/shared/team-target.ts` resolves it in the one order every surface uses.
//
// A name is typed text, so it is held to what a typed path is held to. It reaches one file inside
// the home directory's teams folder and nowhere else; a name with nothing usable in it is refused
// rather than answered with the hidden file an empty slug would name.

import { join } from "node:path";

import { TEAM_FILE_SUFFIX, teamFileName, teamsDir, type PathRoots } from "../shared/paths.ts";

/**
 * Whether typed text is a team name rather than a path.
 *
 * The slash and the suffix are the two spellings that decide it: `crew.team.json` names the file
 * beside wherever the person is standing, and `teams/crew.team.json` names one by its whole path,
 * so both stay paths and nothing is derived behind them.
 */
function isTeamNameText(typed: string): boolean {
  return !typed.includes("/") && !typed.endsWith(TEAM_FILE_SUFFIX);
}

/** What the text in a surface's box asks the worker to act on. */
export type TypedTeamFile =
  /** An empty box: nobody asked for a file, which is the worker's own search. */
  | { kind: "search" }
  /**
   * The one file to act on. `name` is the team to write into a new file when the text was a name,
   * and `undefined` when the person spelled a path, which asks for no name of its own.
   */
  | { kind: "file"; path: string; name: string | undefined }
  /** A name with nothing a file can be named from: it stands for no file at all. */
  | { kind: "empty"; typed: string };

/**
 * The file `typed` asks for, with the team name to write into it when the text was a name.
 *
 * `typed` arrives trimmed, because a field the person cleared is them asking for the plugin's own
 * search and not a file whose name is spaces. A path comes back as it was spelled: resolving one
 * is the resolver's job, and it has to resolve it the one way every surface does.
 */
export function typedTeamFile(roots: PathRoots, typed: string): TypedTeamFile {
  if (typed === "") return { kind: "search" };
  if (!isTeamNameText(typed)) return { kind: "file", path: typed, name: undefined };
  const fileName = teamFileName(typed);
  if (fileName === "") return { kind: "empty", typed };
  return { kind: "file", path: join(teamsDir(roots), fileName), name: typed };
}

/**
 * What the plugin says when a typed name holds nothing a file can be named from.
 *
 * One sentence for both sides of the panel: the read says the name stands for no file, and the
 * write refuses before it asks for a byte. Naming the folder is what makes the sentence actable,
 * because the owner sees where a team file belongs and what its name has to end in.
 */
export function emptyNameRefusal(roots: PathRoots): string {
  const dir = teamsDir(roots);
  return `the name typed holds nothing a team file can be named from: a team file is named <name>${TEAM_FILE_SUFFIX} inside ${dir}`;
}
