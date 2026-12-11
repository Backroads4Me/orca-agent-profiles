// The Node half of path resolution.
//
// `paths.ts` holds the constants and the pure functions, and imports nothing, because
// `build.mjs` bundles the components panel and the custom editor for `platform: browser`
// and a `node:` import in that module fails both builds. This file is what makes the
// same answers out of the real environment, so it is the module a Node surface - the
// worker, the MCP server, `tools/check-teams.ts` - imports.
//
// The stable copy root is `~/.orca/scripts/agent-profiles`, from `os.homedir()`
// (amendment 25). It is deliberately not `$ORCA_USER_DATA_PATH`: the plugin host forks
// with that set to Orca's Electron profile directory, which is `~/.config/orca`, not
// `~/.orca`. `HOME` is in the worker's environment allowlist, so the home directory is
// the one root a worker can always name.

import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  MCP_SERVER_FILE,
  ORCA_ROOT_DIR_NAME,
  SKILL_NAME,
  SKILL_SEGMENTS,
  STABLE_COPY_SEGMENTS,
  TEAM_CLI_FILE,
  claudeSkillsDir,
  secondSkillPath,
  piSkillDir,
  piSkillsDir,
  sharedSkillsDir,
  skillPath,
  stableCopyDir,
  stableServerPath,
  teamCliPath,
  type PathRoots,
} from "./paths.ts";

/** Set by the test harness and by `orca-ide plugin check`; it makes the tripwire below live. */
export const TESTING_ENVIRONMENT_VARIABLE = "APS_TESTING";

/** Whether this process is a test or a check rather than a loaded plugin. */
export function isTestMode(): boolean {
  const value = process.env[TESTING_ENVIRONMENT_VARIABLE];
  return value !== undefined && value !== "" && value !== "0";
}

/** The roots this machine answers with: the real home directory and the Orca folder inside it. */
export function defaultRoots(): PathRoots {
  const home = homedir();
  return { home, orcaRoot: join(home, ORCA_ROOT_DIR_NAME) };
}

/**
 * The folders a test may never write into: Orca's own state, the appimage install the
 * running Orca was launched from, and the Electron profile the plugin host points at.
 *
 * These always come from the real home directory, never from injected roots, which is
 * what makes the tripwire below catch a test that forgot to redirect the roots.
 */
export function protectedRoots(): string[] {
  const home = homedir();
  const roots = [join(home, ORCA_ROOT_DIR_NAME), join(home, ".cache", "orca"), join(home, ".config", "orca")];
  const userData = process.env["ORCA_USER_DATA_PATH"];
  if (userData !== undefined && isAbsolute(userData)) roots.push(resolve(userData));
  return roots;
}

/**
 * Refuse a path that belongs to the running host.
 *
 * A test sets `APS_TESTING` and injects temp roots; if a resolved path still lands under
 * the real `~/.orca` or the live install, the test reached outside its own directory and
 * is stopped at the point of the mistake rather than at whatever it damaged.
 */
export function assertTestSafePath(path: string): string {
  if (!isTestMode()) return path;
  const target = resolve(path);
  for (const root of protectedRoots()) {
    const inside = relative(root, target);
    if (inside === "" || (inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))) {
      throw new Error(`agent-profiles: ${TESTING_ENVIRONMENT_VARIABLE} is set and ${target} is under the live host folder ${root}`);
    }
  }
  return path;
}

/** The stable copy's directory, from the real roots unless a caller injects its own. */
export function resolveStableCopyDir(roots?: Partial<PathRoots>): string {
  return assertTestSafePath(stableCopyDir({ ...defaultRoots(), ...roots }));
}

/** The stable copy of the MCP server, guarded the same way. */
export function resolveStableServerPath(roots?: Partial<PathRoots>): string {
  return assertTestSafePath(stableServerPath({ ...defaultRoots(), ...roots }));
}

/** The stable copy of the team CLI, guarded the same way. */
export function resolveTeamCliPath(roots?: Partial<PathRoots>): string {
  return assertTestSafePath(teamCliPath({ ...defaultRoots(), ...roots }));
}

/** Every skills folder the plugin installs into or reads, under the two roots. */
function liveSkillsRoots(roots: PathRoots): string[] {
  return [
    sharedSkillsDir(roots),
    claudeSkillsDir(roots),
    piSkillsDir(roots),
  ];
}

/**
 * Refuse to name a live skills folder while the test switch is on.
 *
 * The skills folders are read by every agent session on this machine, so a test that resolved
 * these paths from the real home would install the plugin's guidance into the owner's own skills
 * and every later session would load it. A test injects its own roots.
 */
function assertNotLiveSkillsPath(target: string): void {
  if (process.env[TESTING_ENVIRONMENT_VARIABLE] === undefined) return;
  const live = defaultRoots();
  for (const root of liveSkillsRoots(live)) {
    if (target === root || target.startsWith(`${root}${sep}`)) {
      throw new Error(`agent-profiles: ${TESTING_ENVIRONMENT_VARIABLE} is set and ${target} is under the live host skills folder ${root}; a test must inject its own roots`);
    }
  }
}

/**
 * One shipped skill's installed file, under the shared root.
 *
 * The name is the skill's own folder, so every shipped skill is resolved by the same rule and
 * asked the same question about the live skills folders below.
 */
export function resolveSkillPath(roots: Partial<PathRoots> = {}, name: string = SKILL_NAME): string {
  const target = skillPath({ ...defaultRoots(), ...roots }, name);
  assertNotLiveSkillsPath(target);
  return target;
}

/**
 * The extra home one shipped skill is installed in, or nothing when the shared root holds every
 * reader of it. The dispatch skill is the one that has it: a lead whose agent is claude reads its
 * guidance under claude's own skills root and nowhere under `~/.agents`. The team loop skill has no
 * home folder, because the bot install writes it into the lead bot's own folder.
 *
 * That root is a skills folder of the same machine-wide kind as the shared one, so it is asked the
 * same question about the live host folders: a test that resolved it from the real home would
 * install this plugin's guidance into the owner's own claude skills folder.
 */
export function resolveSecondSkillPath(roots: Partial<PathRoots> = {}, name: string): string | undefined {
  const target = secondSkillPath({ ...defaultRoots(), ...roots }, name);
  if (target === undefined) return undefined;
  assertNotLiveSkillsPath(target);
  return target;
}

/**
 * The path whose occupant would shadow one installed skill in pi.
 *
 * It is asked per name because pi keeps the first registration of a name: a folder of ours in
 * pi's own root shadows only the skill it is named for, and the other still loads.
 */
export function resolvePiSkillDir(roots: Partial<PathRoots> = {}, name: string = SKILL_NAME): string {
  const target = piSkillDir({ ...defaultRoots(), ...roots }, name);
  assertNotLiveSkillsPath(target);
  return target;
}

export { MCP_SERVER_FILE, SKILL_SEGMENTS, STABLE_COPY_SEGMENTS, TEAM_CLI_FILE, type PathRoots };
