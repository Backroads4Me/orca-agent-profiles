// The proposal and save contract: the one route a team file takes to disk.
//
// Every team-file write in this plugin goes through this module. A caller names
// a file and a change; the worker resolves nothing it was not told, re-reads the
// file, applies the change to the document it just read, validates the whole
// proposal, writes atomically, and reports the bytes it read back.
// `dev-docs/worker-save-contract.md` is the published form of the boundary, and the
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

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { resolve as resolvePath } from "node:path";

import type { Env } from "../shared/cli.ts";
import { gateIssues, validateTeam, type HostFactsAnswer, type UnverifiedEntry, type ValidationIssue } from "../shared/schema.ts";
import { scrubFields, scrubFieldsOf, unresolved, type ScrubHost } from "../shared/scrubber.ts";
import {
  isTeamFileName,
  notATeamFileName,
  readCause,
  resolveTeamTarget,
  type ReadCause,
  type ReadFs,
  type TeamTargetOrigin,
} from "../shared/team-target.ts";
import { applyChange } from "../shared/proposal.ts";
import { createTeamFile, loadTeamFile, teamFileText, type CreateOutcome } from "./teams.ts";
import { describeCreateReadBack, describeCreateWrite, readBack, writeFileIfChanged, WriteForbidden, WriteModeUnknown, type PathProbe, type WriteFs, type WriteOutcome } from "./fs-writer.ts";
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
  /**
   * The host facts a proposal is checked against, gathered inside this worker.
   * Three answers stay three: `HostFacts` is what this host said, a
   * `{ reason }` is a gather that could not ask, and `undefined` is that no facts
   * were supplied. A request carries no host field, so this dependency is the one
   * way facts reach the check; an absent or failed answer never reads as verified.
   */
  teamHostFacts(): HostFactsAnswer;
  /** Whether this process is Orca checking the plugin, where nothing is written. */
  writesForbidden(env: Env): boolean;
  /**
   * The signing key for the read tokens this instance issues. One per worker
   * process, never sent to a caller: it is what makes a preview's token something
   * only this worker could have produced.
   */
  tokenKey: Uint8Array;
};

/**
 * One request, as a surface sends it.
 *
 * The wire shape is the one `src/shared/protocol.ts` declares, so a screen and
 * the worker cannot drift into sending two different objects under one name. The
 * request carries no host facts: what a caller says about this machine is not a
 * fact about it, and a host check run against the caller's word is a verified
 * answer anyone could manufacture. The worker gathers its own through
 * `SaveContractDeps.teamHostFacts`, which is the only way facts reach a check.
 */
export type ProposalRequest = WireProposalRequest;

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

/**
 * The read token a save has to carry.
 *
 * A caller cannot be trusted to name the bytes it saw, because naming them is
 * free: `proposalToken` is a plain SHA-256, computable by anyone who can read the
 * file, so a digest proves only that a caller did arithmetic. A save that binds to
 * a caller-supplied digest is therefore a save that can arrive with no preview
 * behind it, and a save whose `base` is simply left out compares against nothing.
 *
 * So the token below is issued by the worker and signed with a key that never
 * leaves its process, over the three things a preview actually saw: the file, the
 * bytes it read there, and the bytes those were previewed into. Three properties
 * decide whether a write may go through: the signature says this worker issued the
 * token for this file (a forged, malformed or other-instance token is refused by
 * name), the byte digest says the file still holds what the preview read (a file
 * edited since is `stale`, and the token cannot be talked around by omitting it),
 * and the proposal digest says the change still produces what was approved.
 *
 * The key is drawn once per worker process, so a restart retires every token
 * issued before it instead of honouring them again, and nothing in a request lets a
 * caller compute one.
 */
const TOKEN_PREFIX = "prv1";

/** The hex SHA-256 of a string, without the `sha256:` prefix a reported token carries. */
function digestHex(value: string): string {
  return createHash("sha256").update(new TextEncoder().encode(value)).digest("hex");
}

/** The three things a read token binds a save to. `current` is undefined when the file was absent. */
export type TokenBinding = { path: string; current: string | undefined; intended: string };

function tokenParts(binding: TokenBinding): { current: string; intended: string } {
  return {
    current: binding.current === undefined ? "absent" : digestHex(binding.current),
    intended: digestHex(binding.intended),
  };
}

function tokenMac(key: Uint8Array, path: string, current: string, intended: string): string {
  return createHmac("sha256", key).update(`${TOKEN_PREFIX}\n${path}\n${current}\n${intended}`).digest("hex");
}

function macEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

/** A signing key for one worker instance. Draw it once, at activation, and keep it for the process. */
export function newTokenKey(): Uint8Array {
  return randomBytes(32);
}

/** The read token a preview issues, and the only credential a save will accept for those bytes. */
export function readToken(deps: SaveContractDeps, binding: TokenBinding): string {
  const parts = tokenParts(binding);
  return `${TOKEN_PREFIX}.${parts.current}.${parts.intended}.${tokenMac(deps.tokenKey, binding.path, parts.current, parts.intended)}`;
}

/** Why a token failed to authorize this write. Each is a different caller fault. */
export type ReadTokenVerdict = { ok: true } | { ok: false; why: "unknown" | "stale" | "other proposal" };

/**
 * Verify a read token against the file as it stands and the proposal this call built.
 *
 * The signature is checked first and over the token's own claims, so a token that
 * was not issued here is refused without the check reading anything into the file's
 * state; only a signature this worker produced can earn a `stale` answer.
 */
export function checkReadToken(deps: SaveContractDeps, token: string, binding: TokenBinding): ReadTokenVerdict {
  const parts = token.split(".");
  const [, current, intended, mac] = parts;
  if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX || current === undefined || intended === undefined || mac === undefined) {
    return { ok: false, why: "unknown" };
  }
  if (!macEqual(tokenMac(deps.tokenKey, binding.path, current, intended), mac)) return { ok: false, why: "unknown" };
  const now = binding.current === undefined ? "absent" : digestHex(binding.current);
  if (now !== current) return { ok: false, why: "stale" };
  if (intended !== digestHex(binding.intended)) return { ok: false, why: "other proposal" };
  return { ok: true };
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
  incomplete: ValidationIssue[];
  unverified: UnverifiedEntry[];
  warnings: WriteAnswer["warnings"];
  unavailable: string[];
};

const noFindings = (): ProposalFindings => ({
  issues: [],
  unknownKeys: [],
  hostFindings: [],
  incomplete: [],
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
  // A create is declared by carrying the document it would write, not by a token: the
  // token that proves the file was read and found absent is issued by the preview, so
  // the preview cannot be required to already hold one. The save then has to bring it.
  const creating = request.document !== undefined || request.base?.kind === "absent";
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

  // What the caller says it read is verified in `saveTeamWrite`, once the proposal
  // exists: the read token is signed over the file, the bytes and the bytes they were
  // previewed into, so it can only be checked against all three. Nothing is written
  // before that check, which is what makes `stale` a refusal rather than a report.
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

  // The host facts come from this worker's own dependency, asked once for the whole
  // build, never from the request: the caller's claims about this machine answer no
  // host rule, verified or otherwise.
  const host = deps.teamHostFacts();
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
    const now = validateTeam(parsed, host);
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
  const proposal = validateTeam(JSON.parse(intended) as unknown, host);
  const blocked = gateIssues(proposal, "save");
  if (blocked.length > 0) {
    findings.issues = blocked;
    findings.unknownKeys = unknownKeyNames(blocked);
    return { ok: false, answer: invalid(path, origin, findings, `${path} would not be a valid team`) };
  }
  findings.hostFindings = proposal.issues.filter((issue) => issue.layer === "host");
  findings.incomplete = proposal.issues.filter((issue) => issue.layer === "incomplete");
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

/**
 * What a run that may not write says when the writer's own look found a file it would have had to change.
 *
 * The fast refusal at the top of the door answers "this run was told not to write". This answers the
 * harder case a check has to answer honestly: the run thought it had a no-op, the writer looked and found
 * otherwise, and the rule stopped it before the folder, the temp file and the rename. The person needs to
 * know the check did not write and that the file is not what this run meant to leave.
 */
function pluginCheckReason(path: string, found: "other-bytes" | "absent"): string {
  return found === "absent"
    ? `${path} is not there anymore, and a plugin check writes it no file. ${FILE_LEFT_AS_IT_IS}`
    : `${path} holds other bytes now, and a plugin check writes it no file. ${FILE_LEFT_AS_IT_IS}`;
}

/**
 * What a pre-write read that came back with nothing says about the path, by what the filesystem said of it.
 *
 * `read` answers nothing for a name that holds nothing and for a name whose contents this run cannot open,
 * and a person told the first about the second goes looking for whatever deleted their file. The words come
 * from `readCause`, the same discipline the boundary uses everywhere else a read comes back empty.
 */
const STALE_READ_WORDS: Record<ReadCause, string> = {
  "no file at this path": "was removed while the change was being prepared.",
  "not readable": "cannot be opened while the change is being prepared, so this run cannot say what it holds.",
  "a directory": "is a directory while the change is being prepared, and a team file is written to a file.",
  "not a file": "is not a file this run can read while the change is being prepared.",
};

/** The final pre-write read, and the answer a mismatch produces. */
function finalCheck(deps: SaveContractDeps, proposal: ValidatedProposal): WriteAnswer | undefined {
  const now = deps.readFs.read(proposal.path);
  if (now === undefined) {
    if (proposal.creating) return undefined;
    // Nothing came back, which is the answer for two different facts. The boundary already has the means
    // to tell them apart: `readCause` says what the filesystem said about the name. A name that holds
    // nothing was removed while the change was being prepared; a name that holds something this run cannot
    // open was not, and a person told otherwise goes looking for whatever deleted their file. Nothing has
    // been renamed in either case, so both stay a refusal rather than a write that cannot be verified.
    // `readCause` always answers; the fallback is for the type, and the honest reading of a filesystem
    // that will not say what it found is that this run cannot read it.
    const said = readCause(proposal.path, deps.readFs) ?? "not readable";
    return {
      outcome: "stale",
      path: proposal.path,
      origin: proposal.origin,
      wrote: false,
      cause: said,
      reason: `${proposal.path} ${STALE_READ_WORDS[said]} ${FILE_LEFT_AS_IT_IS}`,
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
    /** Whose look the writer's decision rested on, as the writer said it. Absent on an answer that came
     * through a create, which proved the name free with the exclusive open rather than by looking. */
    reobserved?: boolean,
  ): SaveAnswer => ({
    outcome,
    path: proposal.path,
    origin: proposal.origin,
    wrote,
    ...(reobserved === undefined ? {} : { reobserved }),
    ...(refusal === undefined ? {} : { refusal }),
    ...(reason === undefined ? {} : { reason }),
    ...(disk === undefined ? {} : { current: { text: disk, token: proposalToken(disk) } }),
    intended: { text: proposal.intended, token: proposalToken(proposal.intended) },
    summary: proposal.summary,
    issues: proposal.findings.issues,
    unknownKeys: proposal.findings.unknownKeys,
    hostFindings: proposal.findings.hostFindings,
    incompleteFindings: proposal.findings.incomplete,
    unverified: proposal.findings.unverified,
    warnings: proposal.findings.warnings,
    unavailable: proposal.findings.unavailable,
  });

  // A proposal whose bytes already match the file writes nothing, so it is not what the plugin-check
  // guard is for: the guard exists so a check leaves no byte behind, and the writer's byte-equal no-op
  // leaves none whatever the environment says, the parent folder included. What it is not is an answer
  // on its own. `unchanged` is a success word, and a success word here means the bytes and the
  // permission bits this run attested, so the run asks the writer its three questions and the
  // read-back below asks the bytes and the bits of the file that stands there. Comparing the proposal's
  // snapshot instead would answer both from a look taken before the person approved anything. A create
  // is outside this: its `intended` is never empty, so the comparison cannot match, and a create earns
  // its word from the exclusive open instead.
  const alreadyThere = !proposal.creating && proposal.current === proposal.intended;
  // The rule this run writes under, handed to the writer itself. The refusal below is the fast answer for a
  // write this run can see coming; it is not what keeps a check from writing, because the file can move
  // between that answer and the writer's own look. The writer is asked this rule again after it has
  // decided from its own observation that a write is needed, and before it makes the folder, the temp
  // file or the rename, so no path through this door mutates the disk while a check is running.
  const forbidWrite = (): boolean => deps.writesForbidden(deps.env);

  if (!alreadyThere && deps.writesForbidden(deps.env)) {
    return reported("refused", false, proposal.current, `a plugin check writes no files. ${FILE_LEFT_AS_IT_IS}`, "plugin check");
  }

  // The staleness check reads and the no-op reads, and neither puts a byte anywhere, so both run
  // whatever the environment says about writes. A file that moved since the person approved is
  // `stale` here rather than an `unchanged` that described bytes nobody had just looked at.
  const moved = finalCheck(deps, proposal);
  if (moved !== undefined) return moved;

  // A create goes through the same helper the command line uses, so a file this worker makes
  // carries the mode that helper gives one and a create that failed is told in one vocabulary on
  // both surfaces. What it did is a named outcome, not a caught exception: an `O_EXCL` refused
  // at open and a create that wrote bytes and then fell over are different facts, and an answer
  // that called them the same would be false about the disk.
  const createAnswer = (created: CreateOutcome): SaveAnswer | undefined => {
    switch (created.status) {
      case "created":
        return undefined;
      case "exists":
        // The name was taken when this call opened it and nothing of ours reached the disk, so
        // this is the one create failure allowed to say the file is as it was.
        return reported(
          "refused",
          false,
          deps.readFs.read(proposal.path),
          `${proposal.path} already holds a file. ${FILE_LEFT_AS_IT_IS}`,
          "already holds a file",
        );
      case "not-created":
        return reported("write-failed", false, deps.readFs.read(proposal.path), `${proposal.path} was not created (${created.reason}). Nothing stands at the path.`);
      case "written-and-left":
        // Bytes reached the file, so `wrote` says they did. The words are the writer's, the same
        // ones the command line prints, because one failed create cannot be given two stories:
        // what the path holds, and what a person does next about it.
        return reported(
          "written-but-unfinished",
          true,
          deps.readFs.read(proposal.path),
          describeCreateWrite(proposal.path, created, { actor: "this worker" }),
        );
    }
  };

  // What the writer said it did, kept instead of reconstructed. `wrote` is the writer's own answer to
  // "did this run put bytes at the path", `reobserved` says whose look that decision rested on, and
  // `mode` is the permission bits it settled on. Deciding any of the three from the proposal's snapshot
  // would have the door answer a question it never asked.
  let decision: { wrote: boolean; reobserved?: boolean; mode?: number };
  // The bits a create settled on, kept apart from `decision` because a create proves the name free with
  // its exclusive open rather than by looking, and the answer it gives carries no provenance claim at all.
  let createMode: number | undefined;
  if (proposal.creating) {
    let created: CreateOutcome;
    try {
      created = createTeamFile(proposal.path, proposal.intended, deps.writeFs, forbidWrite);
    } catch (error) {
      // A check found the file is not there, and the veto was heard before the folder was made: nothing of
      // this call is on the disk, so this is a refusal to write and not a create that failed.
      if (error instanceof WriteForbidden) {
        return reported("refused", false, deps.readFs.read(proposal.path), pluginCheckReason(proposal.path, error.found), "plugin check");
      }
      // The create reports its own failures, so a throw reaching here came from preparing the
      // directory: a create that never started, which is what the answer says.
      const reason = error instanceof Error ? error.message : String(error);
      return reported("write-failed", false, deps.readFs.read(proposal.path), `${proposal.path} was not created (${reason}). Nothing stands at the path.`);
    }
    const stopped = createAnswer(created);
    if (stopped !== undefined) return stopped;
    // The exclusive open is what proved the name free and put the bytes down, so this run wrote. It
    // asked no question of the path beforehand, so the answer carries no provenance claim at all.
    decision = { wrote: true };
    // The permission bits the create settled on with `fchmod` on the descriptor its exclusive open made,
    // kept for the read-back below so that `saved` on this road attests bits as it does on the edit road.
    createMode = created.status === "created" ? created.mode : undefined;
  } else {
    try {
      const wrote: WriteOutcome = writeFileIfChanged(proposal.path, proposal.intended, deps.writeFs, undefined, undefined, forbidWrite);
      decision = {
        wrote: wrote.wrote,
        reobserved: wrote.reobserved,
        ...(wrote.mode === undefined ? {} : { mode: wrote.mode }),
      };
    } catch (error) {
      // The writer's own look found a file this run was not allowed to change, and it said so before the
      // folder, the temp file and the rename. Nothing of this call is on the disk, which is the whole of
      // what a check promises, and the answer says so rather than reporting a write that failed.
      if (error instanceof WriteForbidden) {
        return reported("refused", false, deps.readFs.read(proposal.path), pluginCheckReason(proposal.path, error.found), "plugin check");
      }
      // Permission bits that are only reachable by following a link stop the writer before the folder,
      // the temp file and the rename, so this is a run that wrote nothing at all and says so.
      if (error instanceof WriteModeUnknown) {
        return reported("write-failed", false, deps.readFs.read(proposal.path), `${proposal.path} was not written: ${error.causeText}. ${FILE_LEFT_AS_IT_IS}`);
      }
      // The rename is what failed, so the target never changed hands and the answer may say the
      // file is as it was. The error names the temp file this call left beside it, which the call
      // does not remove: resolving that name to clean up could delete a file it never made.
      const reason = error instanceof Error ? error.message : String(error);
      return reported("write-failed", false, deps.readFs.read(proposal.path), `${proposal.path} was not written (${reason}). ${FILE_LEFT_AS_IT_IS}`);
    }
  }

  // The read-back: the same question the installer asks, with the same two answers. The bytes, and the
  // bits the writer decided on, are both asked of the file this run left behind. A run that renamed is
  // reporting what it renamed and a run that took the byte-equal no-op is reporting what it found, and
  // neither gets to claim the other's outcome. Both words mean both questions: `saved` and `unchanged`
  // each attest bytes and bits, so a run that settled on no bits has nothing for the read-back to
  // measure and takes the fail-closed answer instead of either success word.
  const wanted = new TextEncoder().encode(proposal.intended);
  // The byte read opens without following a final-component link, even if the entry changes
  // after the initial check. It is a fresh observation, not the pre-write stale check. The bits are
  // asked of that same opened file, so a name turned into a link after the write answers nothing.
  let seen: string | undefined;
  const probe: PathProbe = {
    entry: (at) => deps.writeFs.entry(at),
    readNoFollow: (at) => {
      const bytes = deps.writeFs.readNoFollow(at);
      seen = bytes === undefined ? undefined : new TextDecoder().decode(bytes);
      return bytes;
    },
    // One look, both halves. The bytes this answer reports and the bits it reports came off the same
    // descriptor, so the door cannot attest a pair that describes two files, and the text it keeps for
    // the answer is the text of the file whose bits it is reporting.
    observeFile: (at) => {
      const seenFile = deps.writeFs.observeFile(at);
      if (seenFile === undefined) return undefined;
      seen = new TextDecoder().decode(seenFile.bytes);
      return seenFile;
    },
  };
  if (proposal.creating) {
    // A create settled on the mode this module gives every new file and set it on the descriptor its
    // exclusive open made, so the file is asked that question too: `saved` means bytes and bits on this
    // road as it means them on the edit road. A create that settled on no bits is not an unasked question
    // to be read as a passed one, so it takes the same fail-closed answer as bits that did not come back.
    // The person is holding a name they were told was a new team file, so the way out belongs in either
    // sentence.
    const created = createMode === undefined ? "bits-unknown" : readBack(proposal.path, wanted, probe, createMode);
    if (created !== "holds-these-bytes") {
      return reported("written-but-readback-failed", true, seen, describeCreateReadBack(proposal.path, created, { actor: "this worker" }));
    }
  } else {
    const back = readBack(proposal.path, wanted, probe, decision.mode);
    // A byte-equal file the run never had bits for is not the attested no-op either: with no bits
    // settled there is no bits question the read-back could have asked, and `unchanged` on this door
    // means what it means on the install side.
    if (back !== "holds-these-bytes" || decision.mode === undefined) {
      // Which of these sentences is true is the writer's business, not the proposal's. "Was written" is a
      // claim about a rename, and only the run that could have done one may make it.
      const said = decision.wrote
        ? {
            unreadable: "was written and could not be read back",
            otherBytes: "does not hold the bytes that were written to it",
            otherBits: "was written and holds the bytes that were written to it, but not the permission bits this run decided on",
            unknownBits: "was written, its bytes read back, and its permission bits could not be read back",
            noBits: "was written, its bytes read back, and its permission bits never came into this run, so they are unverified",
          }
        : {
            unreadable: "was left as it stood and could not be read back, so this run confirms nothing about it",
            otherBytes: "does not hold the bytes this run was asked to leave there, and this run wrote none of them",
            otherBits: "holds the bytes this run was asked to leave under permission bits this run did not decide, and this run wrote none of them",
            unknownBits: "was left as it stood, its bytes read back, and its permission bits could not be read back",
            noBits: "was left as it stood, its bytes read back, and its permission bits never came into this run, so they are unverified",
          };
      const reason =
        back === "cannot-read"
          ? `${proposal.path} ${said.unreadable}`
          : back === "holds-other-bytes"
            ? `${proposal.path} ${said.otherBytes}`
            : back === "holds-other-bits"
              ? `${proposal.path} ${said.otherBits}`
              : back === "holds-these-bytes"
                ? `${proposal.path} ${said.noBits}`
                : `${proposal.path} ${said.unknownBits}`;
      return reported("written-but-readback-failed", decision.wrote, seen, reason, undefined, decision.reobserved);
    }
  }

  // The writer's answer decides which of these two the run is. A run that renamed nothing is `unchanged`
  // whatever the proposal expected to have to do, and a run that renamed is `saved` even when the bytes
  // it renamed in happened to match what the proposal had read from the file.
  return decision.wrote
    ? reported("saved", true, seen, undefined, undefined, decision.reobserved)
    : reported("unchanged", false, seen, "the file already holds these bytes", undefined, decision.reobserved);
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
    // The credential a save has to carry back. It is signed by this worker over
    // this file, these bytes and these intended bytes, which is what a digest on its
    // own cannot be: a digest anyone can read the file can compute.
    readToken: readToken(deps, {
      path: proposal.path,
      current: proposal.creating ? undefined : proposal.current,
      intended: proposal.intended,
    }),
    summary: proposal.summary,
    issues: proposal.findings.issues,
    unknownKeys: proposal.findings.unknownKeys,
    hostFindings: proposal.findings.hostFindings,
    incompleteFindings: proposal.findings.incomplete,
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

  // The read token is what says a preview happened here, on this file, on these
  // bytes. It is verified over the proposal this call just built, so a save cannot
  // arrive with no preview behind it, cannot carry a token from another file or for
  // another change, and cannot dodge the stale check by leaving the token out. That
  // last part is the whole point: a check a caller may omit is a courtesy, not a
  // guarantee, and the guarantee the plan prints is only true if omitting it is
  // refused.
  const binding: TokenBinding = {
    path: built.proposal.path,
    current: built.proposal.creating ? undefined : built.proposal.current,
    intended: built.proposal.intended,
  };
  if (request.base === undefined) {
    return refusedWithFindings(
      built.proposal,
      "no read token",
      `${built.proposal.path} was never previewed by this worker, so nothing here can say which bytes this change was approved against`,
    );
  }
  const verdict = checkReadToken(deps, request.base.token, binding);
  if (!verdict.ok && verdict.why === "stale") {
    return staleAnswer(built.proposal, binding.current, `${built.proposal.path} has changed since it was read`);
  }
  if (!verdict.ok && verdict.why === "unknown") {
    return refusedWithFindings(
      built.proposal,
      "unknown read token",
      `the read token for ${built.proposal.path} was not issued by this worker for that file, so there is no preview here to save against`,
    );
  }
  if (!verdict.ok) {
    return refusedWithFindings(
      built.proposal,
      "approval is not for this write",
      `the read token for ${built.proposal.path} belongs to a different proposal than the change now produces`,
    );
  }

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

/**
 * A refusal that still owes the caller what the checks found: the issues, the keys
 * it did not recognise, and everything that travels beside a save rather than
 * gating it. A refusal that answers only with a name sends a person to a file they
 * cannot read and cannot fix.
 */
function refusedWithFindings(proposal: ValidatedProposal, refusal: SaveRefusalName, reason: string): WriteAnswer {
  const findings = proposal.findings;
  return {
    outcome: "refused",
    path: proposal.path,
    origin: proposal.origin,
    wrote: false,
    refusal,
    reason: `${reason}. ${FILE_LEFT_AS_IT_IS}`,
    issues: findings.issues,
    unknownKeys: findings.unknownKeys,
    hostFindings: findings.hostFindings,
    incompleteFindings: findings.incomplete,
    unverified: findings.unverified,
    warnings: findings.warnings,
    unavailable: findings.unavailable,
  };
}

/** The answer for bytes that are no longer the ones a preview read. Nothing was written. */
function staleAnswer(proposal: ValidatedProposal, current: string | undefined, reason: string): SaveAnswer {
  return {
    outcome: "stale",
    path: proposal.path,
    origin: proposal.origin,
    wrote: false,
    reason: `${reason}. ${FILE_LEFT_AS_IT_IS}`,
    ...(current === undefined ? {} : { current: { text: current, token: proposalToken(current) } }),
  };
}

