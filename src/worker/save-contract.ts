// The proposal and save contract: the one route a team file takes to disk.
//
// Every team-file write in this plugin goes through this module. A caller names
// a file and a change; the worker resolves nothing it was not told, re-reads the
// file, applies the change to the document it just read, validates the whole
// proposal, writes atomically, and reports the bytes it read back.
// `docs/worker-save-contract.md` is the published form of the boundary, and the
// panel is built against that document rather than against this file.
//
// Two operations are the contract - `previewTeamWrite`, then `saveTeamWrite` -
// and the member toggle routes through the same two halves (`buildProposal` and
// `writeProposal`) rather than keeping a write path of its own. One route is the
// point: a second writer would be a second set of rules about what may be saved,
// and the toggle is exactly the write that had no whole-file check while the
// command line did.
//
// The order below is the contract, not an implementation detail:
//
//   1. settle the target the caller named, and refuse rather than choose one;
//   2. read the file, and keep the bytes that read returned;
//   3. compare those bytes with what the caller says it read (`stale`);
//   4. apply the change to the file's own parsed document (`src/shared/proposal.ts`);
//   5. validate the whole proposal at the save gate, which is structure only, so
//      a team written on one machine stays savable on another that has no such
//      agent (plan, Owner decisions 1 and 2);
//   6. scan the proposal for private locators;
//   7. on a save, bind the answer to the approval the person gave;
//   8. re-read once more, and refuse if the bytes moved;
//   9. write through `fs-writer.ts`, the one module with the fs write APIs;
//  10. read the file back and compare, so a displayed success is the disk.
//
// Steps 3, 8 and 10 are three checks, not one. Step 3 catches a file that moved
// between the caller's read and this call. Step 8 is the last moment at which a
// write can honestly be refused. Step 10 is after the rename, where a refusal is
// no longer available: the only honest answer there is that bytes landed and
// could not be verified, which is the outcome named `written-but-readback-failed`.
//
// What this does not give is a compare-and-swap against a writer that ignores
// it. Between step 8 and step 9 another process can replace the file, and the
// rename overwrites it with nothing said. `SAVE_GUARANTEE` states that, in the
// words the owner approved, and a surface that displays the guarantee displays
// those words rather than a stronger sentence of its own.

import { createHash } from "node:crypto";
import { dirname, resolve as resolvePath } from "node:path";

import type { Env } from "../shared/cli.ts";
import { gateIssues, validateTeam, type HostFacts, type UnverifiedEntry, type ValidationIssue } from "../shared/schema.ts";
import { scrubFields, scrubFieldsOf, unresolved, type ScrubHost } from "../shared/scrubber.ts";
import {
  isTeamFileName,
  notATeamFileName,
  resolveTeamTarget,
  type ReadFs,
  type TeamTargetOrigin,
} from "../shared/team-target.ts";
import { applyChange } from "../shared/proposal.ts";
import { loadTeamFile, teamFileText } from "./teams.ts";
import { equalBytes, writeFileIfChanged, type WriteFs } from "./fs-writer.ts";
import {
  FILE_LEFT_AS_IT_IS,
  type ProposalRequest as WireProposalRequest,
  type SaveAnswer,
  type SaveRefusalName,
  type WriteAnswer,
} from "../shared/protocol.ts";

/** What the writer needs from outside this module. A subset of the worker's own deps. */
export type SaveContractDeps = {
  env: Env;
  cwd: string;
  /** The running file's own directory, for step 4 of the resolution order. */
  selfDir: string;
  readFs: ReadFs;
  writeFs: WriteFs;
  /** The host facts the scrubber's identity rules are built from. */
  hostFacts(env: Env): ScrubHost & { unavailable: string[] };
  /** Whether this process is Orca checking the plugin, where nothing is written. */
  writesForbidden(env: Env): boolean;
};

/**
 * One request, as a surface sends it.
 *
 * The wire shape is the one `src/shared/protocol.ts` declares, so a screen and
 * the worker cannot drift into sending two different objects under one name. The
 * host facts are the only thing the worker adds, because they are what the
 * caller that gathered them holds.
 */
export type ProposalRequest = WireProposalRequest & {
  /** The host facts to report findings from, when the caller holds any. */
  host?: HostFacts;
};

/**
 * The one sentence that says what a save guarantees.
 *
 * It is a constant because the guarantee has to be the same on every surface, and
 * it cannot be overstated: the check runs at the last moment before the write, and
 * a write that lands after that moment and before the rename is overwritten with
 * nothing said. The asymmetry is why the sentence matters: a detected mismatch
 * hands back the editor's own bytes so a person can reload or merge, while an
 * undetected overwrite in that gap loses their work with nothing of ours to
 * recover it from.
 */
export const SAVE_GUARANTEE =
  "Agent Profiles refuses a save when bytes of the approved file differ at its final pre-write check; an external write after that check and before rename can still be overwritten without detection.";

/** The token naming one exact byte string: its SHA-256, hex. */
export function proposalToken(bytes: Uint8Array | string): string {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  return `sha256:${createHash("sha256").update(data).digest("hex")}`;
}

/** What a surface with no command line tells a person to do when nothing resolved. */
export function workerTeamAdvice(cwd: string): string {
  return (
    "no team file: type the path of a .team.json file into the Team file box in the " +
    `Agent Profiles panel and press Open, or keep a *.team.json file at or above ${cwd}`
  );
}

/**
 * The team file this request is about, in the one order every surface uses.
 *
 * The worker keeps no aim of its own, so the path a person typed travels with the
 * request. Exported because the read side resolves through here too: a write aimed
 * at one file and a screen reading another is the two-answers failure, and it
 * starts with two resolvers.
 */
export function teamTargetFor(
  deps: SaveContractDeps,
  target: string | undefined,
): { path: string; origin: TeamTargetOrigin } | { answer: WriteAnswer } {
  const typed = (target ?? "").trim();
  const resolved = resolveTeamTarget({
    argv: [],
    env: deps.env,
    besideDir: deps.selfDir,
    cwd: deps.cwd,
    readFs: deps.readFs,
    ...(typed === "" ? {} : { panelPath: typed }),
    advice: workerTeamAdvice(deps.cwd),
  });
  if ("path" in resolved) return resolved;
  if ("ambiguity" in resolved) {
    return { answer: { outcome: "ambiguous", wrote: false, candidates: resolved.ambiguity } };
  }
  if ("unlistable" in resolved) {
    return {
      answer: {
        outcome: "refused",
        wrote: false,
        refusal: "no target",
        reason: `${resolved.unlistable.dir} could not be read while looking for the team file. ${FILE_LEFT_AS_IT_IS}`,
      },
    };
  }
  if ("notFound" in resolved) {
    return { answer: { outcome: "missing", wrote: false, reason: resolved.notFound.advice } };
  }
  return { answer: { outcome: "refused", wrote: false, refusal: "no target", reason: resolved.error } };
}

/** The findings an answer carries beside its outcome, whatever the outcome is. */
export type ProposalFindings = {
  issues: ValidationIssue[];
  unknownKeys: string[];
  hostFindings: ValidationIssue[];
  unverified: UnverifiedEntry[];
  warnings: WriteAnswer["warnings"];
  unavailable: string[];
};

const noFindings = (): ProposalFindings => ({
  issues: [],
  unknownKeys: [],
  hostFindings: [],
  unverified: [],
  warnings: [],
  unavailable: [],
});

/** A proposal that passed every check and is ready to be written. */
export type ValidatedProposal = {
  path: string;
  origin: TeamTargetOrigin;
  /** The bytes the file held when the proposal was built. */
  current: string;
  /** The bytes the write would put there. */
  intended: string;
  /** What the change does, in one clause. The preview shows it; the save repeats it. */
  summary: string;
  findings: ProposalFindings;
  /** Whether this is a create, which the filesystem makes exclusive. */
  creating: boolean;
};

/** What building a proposal produced: the proposal, or the answer that refused it. */
export type Built = { ok: true; proposal: ValidatedProposal } | { ok: false; answer: WriteAnswer };

/**
 * Settle the target and read the file.
 *
 * This is where a write is refused before anything is proposed: the caller named
 * no file, two files could be meant, the name cannot be one a team tool will
 * open, the aim disagrees with the file the surface is showing, the bytes are not
 * the bytes the caller says it read, or there is no file to read at all.
 */
function settle(
  deps: SaveContractDeps,
  request: ProposalRequest,
): { path: string; origin: TeamTargetOrigin; current: string; creating: boolean } | { answer: WriteAnswer } {
  const located = teamTargetFor(deps, request.target?.path);
  if ("answer" in located) return located;
  const { path, origin } = located;

  // A path a person named is written to only if it is a team file's name, the rule the
  // command line applies to `--file` as well. Reading such a path stays allowed: refusing
  // to look would hide the file from the screen that refused to write it. Writing to a name
  // no team tool will open would leave the person holding a file nothing can check.
  const namedByPerson = origin === "panel" || origin === "argument" || origin === "environment";
  if (namedByPerson && !isTeamFileName(path)) {
    return { answer: refused(path, origin, "not a team file name", notATeamFileName(path)) };
  }

  // The switch and the roster have to describe one file. A request that named a path is
  // answered against that path by every other surface, so a write that landed anywhere else
  // would be editing a file the person on screen is not looking at.
  const aimed = (request.target?.path ?? "").trim();
  if (aimed !== "" && resolvePath(deps.cwd, aimed) !== path) {
    return {
      answer: refused(
        path,
        origin,
        "target is not the file on screen",
        `the change named ${aimed}, which is not the file the plugin reads (${path})`,
      ),
    };
  }

  // The file is read through the module that owns reading it, so a failed read is reported in
  // that module's words: what `stat` answered decides which of its five sentences is true, and
  // a second spelling of "there is no readable file at" would be a second claim about the
  // owner's disk that could drift from the first.
  const loaded = loadTeamFile(path, deps.readFs);
  const creating = request.base?.kind === "absent";
  if (!loaded.ok) {
    if (loaded.kind === "unreadable") {
      const cause = loaded.cause;
      if (cause === "no file at this path" && creating === true) {
        // A create has no file to read, which is what its token says. Everything the document
        // holds still has to pass the checks below.
        return { path, origin, current: "", creating: true };
      }
      if (cause === "no file at this path") {
        return { answer: { outcome: "missing", path, origin, wrote: false, cause, reason: loaded.failure } };
      }
      return { answer: { outcome: "unreadable", path, origin, wrote: false, cause, reason: loaded.failure } };
    }
    // The bytes were there and are not a team file this version can read. `invalid` is the
    // answer that carries the issues, and the unknown keys by name, because that is the
    // refusal a person can act on: the strict schema names the key it did not recognise.
    const findings = noFindings();
    findings.issues = loaded.issues ?? [];
    findings.unknownKeys = unknownKeyNames(findings.issues);
    return { answer: { ...invalid(path, origin, findings, loaded.failure), cause: undefined } };
  }
  const current = loaded.text;

  // The stale check, on the bytes this call just read rather than on a timestamp. The
  // caller says what it saw; a file that no longer holds those bytes is refused with the
  // bytes and the token it holds now, so the screen can reload or merge instead of guessing
  // what it lost. Nothing has been written at this point, which is what makes `stale` a
  // refusal rather than a report about a write.
  if (request.base !== undefined && request.base.kind === "bytes" && request.base.token !== proposalToken(current)) {
    return {
      answer: {
        outcome: "stale",
        path,
        origin,
        wrote: false,
        reason: `${path} has changed since it was read. ${FILE_LEFT_AS_IT_IS}`,
        current: { text: current, token: proposalToken(current) },
      },
    };
  }
  if (creating === true) {
    return {
      answer: refused(
        path,
        origin,
        "already holds a file",
        `${path} already holds a file, and a create that read nothing does not replace one`,
      ),
    };
  }

  return { path, origin, current, creating: false };
}

/**
 * Build the proposal: apply the change and judge the whole of it.
 *
 * An edit is applied to the file's own parsed document, never to the validator's
 * output: a save that changes one field leaves every other key, and the order of
 * every other key, exactly as the person wrote it. A create carries its own
 * document, because there is no file to edit, and it is validated exactly like an
 * edit rather than written as it arrived.
 *
 * Exported so the member toggle builds its proposal here too. That is the whole
 * reason the toggle is no longer a write path of its own: it used to mutate the
 * document and save it without ever asking whether the result was a team, which
 * let it switch off the last member the lead could send work to.
 */
export function buildProposal(
  deps: SaveContractDeps,
  settled: { path: string; origin: TeamTargetOrigin; current: string; creating: boolean },
  request: ProposalRequest,
): Built {
  const { path, origin, current, creating } = settled;
  const findings = noFindings();
  findings.unavailable = deps.hostFacts(deps.env).unavailable;

  let source: Record<string, unknown>;
  let summary: string;

  if (creating) {
    if (request.document === undefined || !isRecord(request.document)) {
      return { ok: false, answer: refused(path, origin, "no document", "a create sends the document it would write") };
    }
    source = structuredClone(request.document);
    summary = "created a new team file";
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(current) as unknown;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      findings.issues = [{ path: "", message: `${path} is not valid JSON: ${reason}`, layer: "structure" }];
      return { ok: false, answer: invalid(path, origin, findings, `${path} is not valid JSON`) };
    }
    if (!isRecord(parsed)) {
      return { ok: false, answer: refused(path, origin, "not a team object", `${path} holds JSON, but not an object a team file can be`) };
    }

    // The file as it stands has to be one this plugin can read at all. A file the strict
    // schema already refuses is never rewritten: the proposal would carry the unknown key
    // into a new save, and a screen that cannot read the file cannot fix it either.
    const now = validateTeam(parsed, request.host);
    const refusedNow = gateIssues(now, "save");
    if (refusedNow.length > 0) {
      findings.issues = refusedNow;
      findings.unknownKeys = unknownKeyNames(refusedNow);
      return { ok: false, answer: invalid(path, origin, findings, `${path} is not a team file this version can save`) };
    }
    if (now.data === undefined) {
      return { ok: false, answer: invalid(path, origin, findings, `${path} did not parse as a team`) };
    }

    if (request.change === undefined || request.change.length === 0) {
      return { ok: false, answer: refused(path, origin, "nothing to change", "the change names no field to write") };
    }
    const edited = applyChange(structuredClone(parsed), now.data, request.change);
    if (!edited.ok) {
      return {
        ok: false,
        answer: {
          outcome: "refused",
          path,
          origin,
          wrote: false,
          refusal: edited.refusal,
          reason: `${edited.reason}. ${FILE_LEFT_AS_IT_IS}`,
        },
      };
    }
    source = edited.proposed;
    summary = edited.summary;
  }

  const intended = teamFileText(source);

  // The whole proposal, validated as a file rather than as a set of fields, because what is
  // checked here is what is about to be on disk. The save gate refuses structure only, and
  // every host and incomplete finding travels beside the answer instead of gating it: a
  // team saved on the machine that wrote it must stay savable on one that has no such
  // agent, or the file could not travel through git at all.
  const proposal = validateTeam(JSON.parse(intended) as unknown, request.host);
  const blocked = gateIssues(proposal, "save");
  if (blocked.length > 0) {
    findings.issues = blocked;
    findings.unknownKeys = unknownKeyNames(blocked);
    return { ok: false, answer: invalid(path, origin, findings, `${path} would not be a valid team`) };
  }
  findings.hostFindings = proposal.issues.filter((issue) => issue.layer === "host");
  findings.unverified = proposal.unverified;

  // The privacy scan. A definite match is refused, because the plugin may not put a private
  // locator on disk and leave a person to notice it later; a possible match is reported and
  // decided by a person, because refusing on a guess would have an owner editing their team
  // to satisfy a maybe.
  const scan = unresolved(scrubFields(scrubFieldsOf(source), deps.hostFacts(deps.env)), request.accepted);
  const definite = scan.filter((finding) => finding.tier === "definite");
  if (definite.length > 0) {
    return {
      ok: false,
      answer: {
        outcome: "refused",
        path,
        origin,
        wrote: false,
        refusal: "privacy finding is unresolved",
        reason: `${definite.map((finding) => `${finding.path} matches ${finding.rule}`).join("; ")}; rewrite the field or accept the finding, and nothing was written`,
        warnings: scan,
        unavailable: findings.unavailable,
      },
    };
  }
  findings.warnings = scan;

  return { ok: true, proposal: { path, origin, current, intended, summary, findings, creating } };
}

/** The final pre-write read, and the answer a mismatch produces. */
function finalCheck(deps: SaveContractDeps, proposal: ValidatedProposal): WriteAnswer | undefined {
  const now = deps.readFs.read(proposal.path);
  if (now === undefined) {
    if (proposal.creating) return undefined;
    // The file went away between two reads. Nothing has been renamed, so this is still a
    // refusal rather than a write that cannot be verified.
    return {
      outcome: "stale",
      path: proposal.path,
      origin: proposal.origin,
      wrote: false,
      cause: "no file at this path",
      reason: `${proposal.path} was removed while the change was being prepared. ${FILE_LEFT_AS_IT_IS}`,
    };
  }
  if (proposal.creating) {
    // A create read nothing, and the filesystem will refuse the write outright if a file
    // appeared in the meantime; saying so here is what makes the answer name the file
    // rather than an errno.
    return {
      outcome: "refused",
      path: proposal.path,
      origin: proposal.origin,
      wrote: false,
      refusal: "already holds a file",
      reason: `${proposal.path} already holds a file. ${FILE_LEFT_AS_IT_IS}`,
      current: { text: now, token: proposalToken(now) },
    };
  }
  if (proposalToken(now) === proposalToken(proposal.current)) return undefined;
  return {
    outcome: "stale",
    path: proposal.path,
    origin: proposal.origin,
    wrote: false,
    reason: `${proposal.path} changed between the read that produced the proposal and the write. ${FILE_LEFT_AS_IT_IS}`,
    current: { text: now, token: proposalToken(now) },
    intended: { text: proposal.intended, token: proposalToken(proposal.intended) },
  };
}

/**
 * Write a proposal that passed every check, and report what the disk holds.
 *
 * The write is temp-plus-rename inside the target's own directory (`fs-writer.ts`), so a
 * crash leaves the old file whole, and the existing file's mode is carried across. A create
 * goes through `O_EXCL` instead, because a file that appeared since the read that said there
 * was none is not something a create replaces. The answer comes from the bytes read back
 * after the rename, not from the bytes handed to it: a success a screen displays has to be
 * what the disk holds.
 */
export function writeProposal(deps: SaveContractDeps, proposal: ValidatedProposal): SaveAnswer {
  const reported = (
    outcome: SaveAnswer["outcome"],
    wrote: boolean,
    disk: string | undefined,
    reason?: string,
    refusal?: SaveAnswer["refusal"],
  ): SaveAnswer => ({
    outcome,
    path: proposal.path,
    origin: proposal.origin,
    wrote,
    ...(refusal === undefined ? {} : { refusal }),
    ...(reason === undefined ? {} : { reason }),
    ...(disk === undefined ? {} : { current: { text: disk, token: proposalToken(disk) } }),
    intended: { text: proposal.intended, token: proposalToken(proposal.intended) },
    summary: proposal.summary,
    issues: proposal.findings.issues,
    unknownKeys: proposal.findings.unknownKeys,
    hostFindings: proposal.findings.hostFindings,
    unverified: proposal.findings.unverified,
    warnings: proposal.findings.warnings,
    unavailable: proposal.findings.unavailable,
  });

  // A proposal whose bytes already match the file writes nothing, so it is not what the
  // plugin-check guard is for: the guard exists so a check leaves no byte behind, and a
  // no-op leaves none whatever the environment says.
  if (proposal.current === proposal.intended) {
    return reported("unchanged", false, proposal.current, "the file already holds these bytes");
  }

  if (deps.writesForbidden(deps.env)) {
    return reported("refused", false, proposal.current, `a plugin check writes no files. ${FILE_LEFT_AS_IT_IS}`, "plugin check");
  }

  const moved = finalCheck(deps, proposal);
  if (moved !== undefined) return moved;

  try {
    if (proposal.creating) {
      deps.writeFs.mkdir(dirname(proposal.path));
      deps.writeFs.createExclusive(proposal.path, new TextEncoder().encode(proposal.intended));
    } else {
      writeFileIfChanged(proposal.path, proposal.intended, deps.writeFs);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // A create that found a file is the filesystem refusing rather than a write that failed,
    // and the temp-plus-rename path removes its own temp file on the way out, so nothing
    // landed either way; which of the two it was is what the caller needs to say.
    if (proposal.creating && deps.readFs.exists(proposal.path)) {
      return reported(
        "refused",
        false,
        deps.readFs.read(proposal.path),
        `${proposal.path} already holds a file. ${FILE_LEFT_AS_IT_IS}`,
        "already holds a file",
      );
    }
    return reported("write-failed", false, deps.readFs.read(proposal.path), `${proposal.path} was not written (${reason}). ${FILE_LEFT_AS_IT_IS}`);
  }

  // The read-back. Everything above could still be refused; from here a refusal would be a
  // lie, because a rename has already happened. So the answer reports the bytes that are
  // actually there under a name that says they were not verified.
  const disk = deps.readFs.read(proposal.path);
  const wanted = new TextEncoder().encode(proposal.intended);
  if (disk === undefined) {
    return reported("written-but-readback-failed", true, undefined, `${proposal.path} was written and could not be read back`);
  }
  if (!equalBytes(new TextEncoder().encode(disk), wanted)) {
    return reported("written-but-readback-failed", true, disk, `${proposal.path} does not hold the bytes that were written to it`);
  }

  const unchanged = equalBytes(new TextEncoder().encode(proposal.current), wanted);
  return reported(unchanged ? "unchanged" : "saved", !unchanged, disk, unchanged ? "the file already holds these bytes" : undefined);
}

/**
 * Show the change. Nothing here opens the file for writing: the preview reads, applies,
 * validates and scans, and hands back the exact bytes a save would write together with the
 * token and the digest that bind the person's approval to them.
 *
 * A preview that says `saved` would be a lie, so the outcome is `previewed` and `wrote` is
 * false on every path through here.
 */
export function previewTeamWrite(deps: SaveContractDeps, request: ProposalRequest): WriteAnswer {
  const settled = settle(deps, request);
  if ("answer" in settled) return { ...settled.answer, wrote: false };
  const built = buildProposal(deps, settled, request);
  if (!built.ok) return built.answer;
  const proposal = built.proposal;
  return {
    outcome: "previewed",
    path: proposal.path,
    origin: proposal.origin,
    wrote: false,
    current: { text: proposal.current, token: proposalToken(proposal.current) },
    intended: { text: proposal.intended, token: proposalToken(proposal.intended) },
    summary: proposal.summary,
    issues: proposal.findings.issues,
    unknownKeys: proposal.findings.unknownKeys,
    hostFindings: proposal.findings.hostFindings,
    unverified: proposal.findings.unverified,
    warnings: proposal.findings.warnings,
    unavailable: proposal.findings.unavailable,
  };
}

/**
 * Write the change the person approved.
 *
 * A save re-does every check rather than trusting the preview it follows, and then refuses
 * unless the bytes it would write are the bytes that were approved for that file. That
 * binding is what makes the preview mean something: a save cannot quietly apply the change
 * to newer content, because the digest it recomputes would not be the one approved.
 */
export function saveTeamWrite(deps: SaveContractDeps, request: ProposalRequest): SaveAnswer {
  const settled = settle(deps, request);
  if ("answer" in settled) return settled.answer;
  const built = buildProposal(deps, settled, request);
  if (!built.ok) return built.answer;

  const approval = request.approved;
  if (approval === undefined || approval.path !== built.proposal.path || approval.digest !== proposalToken(built.proposal.intended)) {
    return {
      outcome: "refused",
      path: built.proposal.path,
      origin: built.proposal.origin,
      wrote: false,
      refusal: "approval is not for this write",
      reason: `the change was not previewed for ${built.proposal.path}, so nothing was approved to write there. ${FILE_LEFT_AS_IT_IS}`,
      issues: built.proposal.findings.issues,
      unknownKeys: built.proposal.findings.unknownKeys,
      hostFindings: built.proposal.findings.hostFindings,
      unverified: built.proposal.findings.unverified,
      warnings: built.proposal.findings.warnings,
      unavailable: built.proposal.findings.unavailable,
    };
  }

  return writeProposal(deps, built.proposal);
}

/** The unrecognized keys, by name, out of the issues that refused the proposal. */
export function unknownKeyNames(issues: readonly ValidationIssue[]): string[] {
  const names: string[] = [];
  for (const issue of issues) {
    const quoted = /^unrecognized key "(.+)"$/.exec(issue.message);
    if (quoted?.[1] !== undefined && !names.includes(quoted[1])) names.push(quoted[1]);
  }
  return names;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refused(path: string, origin: TeamTargetOrigin, refusal: SaveRefusalName, reason: string): WriteAnswer {
  return { outcome: "refused", path, origin, wrote: false, refusal, reason: `${reason}. ${FILE_LEFT_AS_IT_IS}` };
}

function invalid(path: string, origin: TeamTargetOrigin, findings: ProposalFindings, reason: string): WriteAnswer {
  return {
    outcome: "invalid",
    path,
    origin,
    wrote: false,
    reason: `${reason}. ${FILE_LEFT_AS_IT_IS}`,
    issues: findings.issues,
    unknownKeys: findings.unknownKeys,
    hostFindings: findings.hostFindings,
    unverified: findings.unverified,
    warnings: findings.warnings,
    unavailable: findings.unavailable,
  };
}

