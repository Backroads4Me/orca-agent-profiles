// The team-file checker behind `npm run teams`.
//
// It validates the two presets that ship with the plugin, and every `*.team.json` in the
// It validates the two presets that ship with the plugin, and every `*.team.json` in the
// ignored `local/` folder when that folder exists, and reports each kind of report on its
// own line: structure issues are failures, and host rules that could not be answered and
// values the team leaves unchosen are reported and are not. A checker with no host facts
// must not fail a team for answers it never asked for, which is amendment 2's rule for
// read-only consumers; the destructive paths are the ones that refuse unverified entries,
// and they ask the panel.
//
// Usage:
//   node tools/check-teams.ts [--local <dir>]
//
// `--local` replaces the folder searched for `*.team.json`, which is how its own test
// points it at a temp tree. It exits 1 when any team carries a structure issue.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { gateIssues, validateTeam, type UnverifiedEntry, type ValidationIssue } from "../src/shared/schema.ts";
import { PRESETS, type Preset } from "../src/shared/presets.ts";
import { TEAM_FILE_SUFFIX } from "../src/shared/paths.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
/** One team the checker reports on, or the one true thing to say about a file it could not read. */
type Subject = { label: string; team: unknown; parseError?: string };

/** The preset teams, labelled with the id a report can be read against. */
function presetSubjects(presets: readonly Preset[]): Subject[] {
  return presets.map((preset) => ({ label: `preset ${preset.id} (${preset.name})`, team: preset.team }));
}

/** Every `*.team.json` in `dir`, sorted, or nothing when the folder is absent. */
function localSubjects(dir: string): { subjects: Subject[]; present: boolean } {
  if (!existsSync(dir)) return { subjects: [], present: false };
  const subjects = readdirSync(dir)
    .filter((name) => name.endsWith(TEAM_FILE_SUFFIX))
    .sort()
    .map((name) => {
      const path = join(dir, name);
      const stat = statSync(path, { throwIfNoEntry: false });
      // A directory or an unreadable file is not a syntax problem, and calling it one would
      // send whoever reads the report to the wrong line of the wrong file.
      if (stat === undefined || !stat.isFile()) {
        return { label: `local/${name}`, team: undefined, parseError: `${path} is listed but is not a readable file` };
      }
      try {
        return { label: `local/${name}`, team: JSON.parse(readFileSync(path, "utf8")) as unknown };
      } catch (error) {
        if (!(error instanceof SyntaxError)) {
          return { label: `local/${name}`, team: undefined, parseError: `${path} could not be read: ${error instanceof Error ? error.message : String(error)}` };
        }
        // A file that is not JSON has no fields to report on, so it gets the one true
        // sentence rather than a placeholder team: handing the validator an object nobody
        // wrote prints five schema errors about a file that only has a syntax problem.
        return { label: `local/${name}`, team: undefined, parseError: `${path} is not valid JSON` };
      }
    });
  return { subjects, present: true };
}

function report(label: string, issues: ValidationIssue[], unverified: UnverifiedEntry[]): void {
  const structure = issues.filter((issue) => issue.layer === "structure");
  const host = issues.filter((issue) => issue.layer === "host");
  // A value the team leaves unchosen is neither a structure failure nor a host failure: the
  // starter teams ship blank agents on purpose (amendment 5), so it is reported and not failed.
  const unchosen = issues.filter((issue) => issue.layer === "incomplete");
  const parts: string[] = [];
  parts.push(structure.length === 0 ? "structure clean" : `${structure.length} structure issue(s)`);
  parts.push(host.length === 0 ? "no host rule failed" : `${host.length} host rule(s) failed`);
  parts.push(unchosen.length === 0 ? "nothing unchosen" : `${unchosen.length} value(s) left unchosen`);
  parts.push(unverified.length === 0 ? "nothing unverified" : `${unverified.length} host rule(s) unverified`);
  console.log(`${structure.length === 0 ? "ok  " : "FAIL"} ${label}: ${parts.join(", ")}`);
  for (const issue of structure) console.log(`     ${issue.path}: ${issue.message}`);
  for (const issue of host) console.log(`     ${issue.path}: ${issue.message}`);
  for (const issue of unchosen) console.log(`  !  ${issue.path}: ${issue.message}`);
  for (const entry of unverified) console.log(`  ?  ${entry.path}: ${entry.message}`);
}

/** A file that is not JSON is reported once, as the syntax problem it is. */
function reportParseFailure(label: string, message: string): void {
  console.log(`FAIL ${label}: ${message}`);
}

/** Parse the arguments this tool accepts; anything else is a usage error. */
export function parseArgs(argv: string[]): { localDir: string } {
  let localDir = join(repoRoot, "local");
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--local") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error("--local needs a directory");
      localDir = value;
      index += 1;
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
  }
  return { localDir };
}

/** Check every team this tool knows about. Returns the process exit code. */
export function checkAll(options: { localDir: string }): number {
  const local = localSubjects(options.localDir);
  const subjects = [...presetSubjects(PRESETS), ...local.subjects];
  let failures = 0;
  for (const subject of subjects) {
    if (subject.parseError !== undefined) {
      reportParseFailure(subject.label, subject.parseError);
      failures += 1;
      continue;
    }
    const result = validateTeam(subject.team);
    // The save gate is what a structure failure means here: everything the checker refuses
    // is a structure issue. What it reports is wider than what it refuses, so a host rule it
    // never asked about and a value the team leaves unchosen both still reach the output.
    const refused = gateIssues(result, "save");
    report(subject.label, result.issues, result.unverified);
    if (refused.length > 0) failures += 1;
  }
  console.log(local.present ? `local: read ${local.subjects.length} team file(s) from ${options.localDir}` : `local: no ${options.localDir} folder, skipped`);
  console.log(failures === 0 ? `teams: ${subjects.length} team(s) structure-clean` : `teams: ${failures} of ${subjects.length} team(s) have structure issues`);
  return failures === 0 ? 0 : 1;
}

// Run only as a command, so the test can import the functions above without printing.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let options: { localDir: string };
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`check-teams: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  process.exit(checkAll(options));
}
