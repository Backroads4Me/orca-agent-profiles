// The panel: the owner's view of the team file the plugin resolves, and the one place
// every problem in it is listed.
//
// The panel holds no copy of the team. Every fact on screen came from a worker request, and
// where nothing has answered the screen says so, rather than claiming a state nobody established.
// The only change it can make - showing a member to the lead or hiding it - goes back to the
// worker, which revalidates and writes. A panel that kept its own editable team would be a
// second copy of a file that is shared through git, and the two would disagree (brief 251-255,
// design part 4).
//
// Two surfaces of one team therefore read one source: the status line counts the problems
// (`agent-profiles.status`), and this panel lists them, its members' badges derived from the
// validator's entries rather than from a second set of rules. The validator reports one entry
// per slot, so a member whose agent is missing is named once here and not three times
// (amendment 55).
//
// What the owner decides about privacy - that a `possible` finding is not private after all -
// lives in this panel's memory for as long as the panel is open, and nowhere else. It is never
// written to plugin storage, and the worker treats it as an unauthenticated claim: it
// recomputes the report from the file and matches each acceptance by path, class and digest
// (amendments 63, 70, 74). Whether an export may go ahead is the worker's answer, never this
// panel's arithmetic.
//
// Display-only state - which team file is open, the member sort, which sections were last
// open - is the panel's own and lives in plugin storage under its own keys (brief 304-306).
// The panel's bundle stays a panel's bundle: it asks the worker to validate and to scrub,
// which is what keeps `dist/panel.mjs` well inside the 1 MiB one file may take in the browser
// sandbox (amendment 53).
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Collapsible,
  EmptyState,
  Heading,
  KeyValue,
  List,
  ListItem,
  Row,
  Stack,
  Switch,
  Table,
  Text,
  Toolbar,
  plugin,
  read,
  set,
  update,
} from "orca";
import type { OrcaNode, PanelContext, TableColumn, Tone } from "orca";
import {
  READINESS_REQUEST,
  RECHECK_REQUEST,
  SCRUB_REQUEST,
  SET_MEMBER_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  type Readiness,
  type ScrubAnswer,
  type SetMemberInput,
  type TeamList,
  type TeamStatus,
  type TeamStatusIssue,
  type WorkerStatus,
} from "../shared/protocol.ts";
import {
  MEMBER_SORT_KEY,
  type MemberSort,
  type MemberSortColumn,
  type PanelSections,
  SECTIONS_KEY,
} from "./display-state.ts";
import {
  acceptFinding,
  acceptPossible,
  type ScrubAcceptance,
  type ScrubFinding,
  type ScrubReport,
} from "../shared/scrubber.ts";
import type { ValidationLayer } from "../shared/schema.ts";

// ---------------------------------------------------------------------------
// State. Persisted keys are the panel's own display state; `accepted` is deliberately
// not persisted at all (amendment 70).
// ---------------------------------------------------------------------------
/**
 * A line the panel has to say about a request, and which of the two things happened. A worker
 * that did not answer and a worker that answered and refused are different facts about the
 * plugin, and a person deciding what to do next needs them kept apart.
 */
type Notice = { kind: "unanswered" | "refused"; line: string };


const status = atom<WorkerStatus | null>(null);
const listing = atom<TeamList | null>(null);
const detail = atom<TeamStatus | null>(null);
const scan = atom<ScrubAnswer | null>(null);
const readiness = atom<Readiness | null>(null);
const accepted = atom<readonly ScrubAcceptance[]>([]);
const notice = atom<Notice[]>([]);
/** Whether the team-file request has come back, answered or not. It is what keeps "I have heard
 * nothing about a team file" from quietly becoming "there is no team file". */
const asked = atom(false);
const busy = atom(false);
const memberSort = atom<MemberSort>(MEMBER_SORT_KEY, { column: "member", direction: "asc" }, { persist: "storage" });
const sections = atom<PanelSections>(SECTIONS_KEY, { held: true, export: true }, { persist: "storage" });

/** Aborts the panel's outstanding requests when Orca closes it. */
let signal: AbortSignal | undefined;

/**
 * Two host limits, two different failures, both reached only by a person typing a long value
 * into a team file. A text node over 16 KiB refuses the whole render ("text is too long"), so
 * every text child is clipped here at 3000 characters, which is under the limit even where one
 * character costs four bytes. A string a component *carries as a prop* has a far tighter limit
 * of 1,024 characters, and it fails worse: an oversized cell is not dropped on its own, the
 * whole Table row set is discarded and Orca draws a placeholder, and an oversized ListItem key
 * refuses the render outright. So props - cells, labels, keys, titles, descriptions, values -
 * go through `clipProp`, and nothing may assume a length it did not measure.
 */
const MAX_TEXT = 3_000;
const MAX_PROP = 1_024;

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** A text child: 3,000 characters, under the 16 KiB a node may carry. */
function clip(text: string): string {
  return cut(text, MAX_TEXT);
}

/** A prop the host validates: 1,024 characters, or Orca discards more than the one string. */
function clipProp(text: string): string {
  return cut(text, MAX_PROP);
}

/**
 * Keys for rows the panel draws out of a team file. Positional on purpose: none of these rows
 * carries state or takes focus, so a key reused at the same position simply re-renders from the
 * props it was given. A key built from file content would be a second host-validated prop, and a
 * long team value then takes the whole render off the screen, roster and toggles included, which
 * is what `tests/panel.test.ts`'s long-text test exists to catch.
 */
function positionKey(prefix: string, index: number): string {
  return `${prefix}.${String(index)}`;
}


/**
 * One request, answered or named. A panel that swallowed a failure would show a team that
 * is simply missing from the screen, which is the worse of the two outcomes: every request
 * puts its failure into `notice` instead.
 */
async function ask<T>(name: string, run: () => Promise<T>, put: (value: T) => void): Promise<void> {
  try {
    put(await run());
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const line = clip(`${name}: ${reason}`);
    update(
      notice,
      (lines) =>
        lines.some((each) => each.kind === "unanswered" && each.line === line)
          ? lines
          : [...lines, { kind: "unanswered" as const, line }],
    );
  }
}

const options = () => (signal === undefined ? undefined : { signal });

async function load(): Promise<void> {
  const grants = [...read(accepted)];
  // Every request below asks again, so a line naming one that failed is now about a request
  // that has been retried. Leaving them would let a panel that recovered keep saying it is
  // degraded; whatever still fails re-adds its own line as it fails.
  set(notice, []);
  set(busy, true);
  try {
    await Promise.all([
      ask(STATUS_REQUEST, () => plugin.request(STATUS_REQUEST, undefined, options()), (next) => set(status, next)),
      ask(TEAM_LIST_REQUEST, () => plugin.request(TEAM_LIST_REQUEST, undefined, options()), (next) => set(listing, next)),
      ask(TEAM_STATUS_REQUEST, () => plugin.request(TEAM_STATUS_REQUEST, undefined, options()), (next) => set(detail, next)),
      ask(SCRUB_REQUEST, () => plugin.request(SCRUB_REQUEST, undefined, options()), (next) => set(scan, next)),
      ask(READINESS_REQUEST, () => plugin.request(READINESS_REQUEST, { accepted: grants }, options()), (next) => set(readiness, next)),
    ]);
  } finally {
    // Every request has come back by now, answered or not, which is what lets the body tell
    // "still waiting" apart from "asked and got nothing".
    set(asked, true);
    set(busy, false);
  }
}

/** The one mutation the panel offers. The worker answers with the team as it now stands. */
async function setMember(name: string, enabled: boolean): Promise<void> {
  const input: SetMemberInput = { name, enabled };
  set(busy, true);
  try {
    await ask(SET_MEMBER_REQUEST, () => plugin.request(SET_MEMBER_REQUEST, input, options()), (result) => {
      set(detail, result.team);
      // A refusal is an answer, so it does not join the lines that say nobody answered; lines
      // from an earlier attempt at the same change are replaced, and nothing else is.
      const kept = read(notice).filter((each) => each.kind !== "refused");
      set(notice, result.status === "refused" ? [...kept, { kind: "refused" as const, line: clip(result.reason ?? `${name}: the worker refused the change`) }] : kept);
    });
  } finally {
    set(busy, false);
  }
}

/**
 * Grant acceptances for findings the owner has decided are not private. The list is sent to
 * the worker, which recomputes the report from the file and answers what is left: the panel's
 * own view decides which rows read "accepted" and never whether an export may go ahead.
 */
function grant(more: readonly ScrubAcceptance[]): void {
  const next = [...read(accepted)];
  for (const each of more) {
    if (!next.some((had) => had.path === each.path && had.rule === each.rule && had.digest === each.digest)) next.push(each);
  }
  set(accepted, next);
  void ask(READINESS_REQUEST, () => plugin.request(READINESS_REQUEST, { accepted: next }, options()), (answer) =>
    set(readiness, answer),
  );
}

/** The worker's scan as the report shape the scrubber's own gestures take. */
function reportOf(answer: ScrubAnswer): ScrubReport {
  return { findings: answer.findings, counts: answer.counts, clean: answer.clean, summary: () => answer.lines };
}

// ---------------------------------------------------------------------------
// Member badges. Each is the validator's own entry for the member's slot, so this panel
// adds no rules of its own and shows one line per slot (amendment 55).
// ---------------------------------------------------------------------------

/** The slot a badge reports, most consequential first: no agent means nothing runs. */
const BADGE_SLOTS = ["agent", "whenToUse", "model", "effort"] as const;
/**
 * A badge says what the validator's entry for that slot established, and the layer is half of
 * that fact. `incomplete` is a slot nobody filled, `host` is a value this machine turned down,
 * `unverified` is nobody having been able to ask at all, and `structure` is a value too malformed
 * to use. Labelling from the slot alone let an agent nobody could check read as a missing one,
 * which is a claim about the owner's machine that no worker ever made: amendment 55 keeps this
 * panel from adding rules of its own, and this table is what keeps it from adding facts.
 */
const BADGE_LABEL: Record<(typeof BADGE_SLOTS)[number], Record<ValidationLayer | "unverified", string>> = {
  agent: { structure: "agent unusable", host: "agent not offered", incomplete: "agent missing", unverified: "agent not checked here" },
  whenToUse: { structure: "whenToUse empty", host: "whenToUse refused", incomplete: "whenToUse empty", unverified: "whenToUse not checked here" },
  model: { structure: "model unusable", host: "model not offered", incomplete: "model missing", unverified: "model not checked here" },
  effort: { structure: "effort unusable", host: "effort refused", incomplete: "effort missing", unverified: "effort not checked here" },
};
const LAYER_TONE: Record<ValidationLayer | "unverified", Tone> = {
  structure: "danger",
  host: "warning",
  incomplete: "warning",
  unverified: "neutral",
};

type Badge_ = { tone: Tone; label: string };

function memberBadge(path: string, enabled: boolean): Badge_ {
  const entries = (read(detail)?.issues ?? []).filter((issue) => issue.path.startsWith(`${path}.`));
  for (const slot of BADGE_SLOTS) {
    const entry = entries.find((issue) => issue.path === `${path}.${slot}`);
    if (entry !== undefined) return { tone: LAYER_TONE[entry.layer], label: BADGE_LABEL[slot][entry.layer] };
  }
  if (entries.length > 0) return { tone: LAYER_TONE[entries[0]!.layer], label: "read the list" };
  if (!enabled) return { tone: "neutral", label: "hidden from the lead" };
  return { tone: "success", label: "OK" };
}

// The roster's own columns. The agent and the model a member is meant to run on are not
// columns: a missing or refused one is a status, and the badge on the member's control row
// says which slot it is, in the validator's own terms (amendment 55).
const MEMBER_COLUMNS: readonly TableColumn[] = [
  { key: "member", label: "Member", minWidth: "sm", sortable: true },
  { key: "whenToUse", label: "Chooses it when", hideBelow: "sm", sortable: true },
  { key: "writes", label: "Writes", width: "xs", align: "center", sortable: true },
  { key: "selection", label: "Selection", width: "xs", align: "center", hideBelow: "sm", sortable: true },
];

const SORT_COLUMNS: readonly MemberSortColumn[] = ["member", "whenToUse", "writes", "selection"];

/** Orca reports a header click as a column key; one the panel does not sort by reads as the file's order. */
function sortColumn(reported: string): MemberSortColumn {
  return SORT_COLUMNS.includes(reported as MemberSortColumn) ? (reported as MemberSortColumn) : "member";
}

/** Sorting is the panel's, so the order the owner chose survives the next request. */
function sortedRows(): { key: string; cells: Record<string, string | boolean | null> }[] {
  const members = read(detail)?.members ?? [];
  const { column, direction } = read(memberSort);
  const rows = members.map((member, index) => ({
    key: positionKey("members", index),
    order: index,
    name: member.name,
    whenToUse: member.whenToUse,
    writes: member.writes ? "yes" : "no",
    selection: member.selection,
  }));
  const by: Record<MemberSortColumn, (row: (typeof rows)[number]) => string | number> = {
    member: (row) => row.name,
    whenToUse: (row) => row.whenToUse,
    writes: (row) => row.writes,
    selection: (row) => row.selection,
  };
  const read0 = by[column];
  const ranked = [...rows].sort((a, b) => {
    const left = read0(a);
    const right = read0(b);
    const each = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
    return direction === "asc" ? each || a.order - b.order : each || b.order - a.order;
  });
  return ranked.map((row) => ({
    key: row.key,
    cells: {
      member: clipProp(row.name),
      whenToUse: clipProp(row.whenToUse),
      writes: row.writes,
      selection: clipProp(row.selection),
    },
  }));
}

// ---------------------------------------------------------------------------
// The drawing.
// ---------------------------------------------------------------------------

export function setup(ctx: PanelContext): void {
  signal = ctx.signal;
  // The worker writes a team file and posts this; the panel re-reads rather than keeping the
  // answer it already had, so two panels and the MCP server all see one file.
  ctx.subscriptions.push(plugin.on(TEAM_CHANGED_EVENT, () => void load()));
  void load();
}

export default function Panel(): OrcaNode {
  return (
    <Stack gap="md">
      <Toolbar label="Team">
        <Button icon="refresh" variant="ghost" disabled={read(busy)} onPress={() => void load()}>
          Refresh
        </Button>
        <Button
          icon="gauge"
          variant="ghost"
          disabled={read(busy)}
          onPress={() => void ask(RECHECK_REQUEST, () => plugin.request(RECHECK_REQUEST, undefined, options()), (next) => set(status, next))}
        >
          Check again
        </Button>
      </Toolbar>
      {statusLine()}
      {notices()}
      {teamList()}
      {bodySlot()}
    </Stack>
  );
}

function statusLine(): OrcaNode {
  const line = read(status);
  if (line === null) return <Text muted>Waiting for the worker.</Text>;
  return (
    <Row gap="sm" align="center" wrap>
      <Badge tone={line.tone}>{line.text}</Badge>
      <Text muted>{line.checked ? clip(line.tooltip) : "the first check has not finished"}</Text>
    </Row>
  );
}

function notices(): OrcaNode {
  const lines = read(notice);
  if (lines.length === 0) return null;
  // Two titles, because two different things happened. Lines in the first callout are requests
  // nobody answered; lines in the second are the worker answering and declining, which is an
  // answer and must not read as a breakdown (`tests/panel.test.ts` drives both).
  const stalled = lines.filter((each) => each.kind === "unanswered");
  const declined = lines.filter((each) => each.kind === "refused");
  return (
    <Stack gap="sm">
      {stalled.length === 0 ? null : (
        <Callout tone="danger" title="The worker could not answer" icon="warning">
          <Stack gap="xs">
            {stalled.map((each, index) => (
              <Text key={positionKey("stalled", index)}>{each.line}</Text>
            ))}
          </Stack>
        </Callout>
      )}
      {declined.length === 0 ? null : (
        <Callout tone="danger" title="The worker refused the change" icon="error">
          <Stack gap="xs">
            {declined.map((each, index) => (
              <Text key={positionKey("declined", index)}>{each.line}</Text>
            ))}
          </Stack>
        </Callout>
      )}
    </Stack>
  );
}

function teamList(): OrcaNode {
  const known = read(listing);
  if (known === null) return <Text muted>Asking the worker which team files it knows of.</Text>;
  // The list is what the worker resolved and listed, read from the file system by the one
  // resolution rule every surface uses (D15). It is not a switcher: choosing a different
  // file here would put the panel out of step with the status line and the MCP server,
  // which answer for the file the plugin resolves.
  return (
    <Card title="Team files" description={clipProp(known.dir ?? "the plugin's own resolution")}>
      {known.files.length === 0 ? (
        <Text muted>No team file was found. Name one with AGENT_PROFILES_TEAM or keep one above this window.</Text>
      ) : (
        <List label="Team files">
          {known.files.map((path, index) => (
            <ListItem
              key={positionKey("team-file", index)}
              title={clipProp(path.slice(path.lastIndexOf("/") + 1))}
              description={clipProp(path)}
              current={path === known.current}
            />
          ))}
        </List>
      )}
    </Card>
  );
}


/**
 * What the panel knows about the team file, and the one place the screen decides it. Each state
 * is a different fact and each gets its own words, because the failure mode of this panel is
 * saying something the worker never told it: `asking` and `unanswered` are the panel admitting it
 * has heard nothing, `absent` is the worker establishing that there is no file, `refused` is the
 * worker establishing that it will not read the file it found, and `team` is a file it read as a
 * team. Absence may be claimed only in `absent`, and a body drawn only in `team`: an answer
 * carrying a path *and* a failure is a file nobody validated, and hanging a green "No problems"
 * over it is the one thing this panel may not do (D53).
 */
type BodyState =
  | { kind: "asking" }
  | { kind: "unanswered" }
  | { kind: "absent" }
  | { kind: "refused"; failure: string }
  | { kind: "team"; team: TeamStatus & { path: string } };

function readAsTeam(answer: TeamStatus): answer is TeamStatus & { path: string } {
  return answer.path !== undefined;
}

function bodyState(answer: TeamStatus | null, hasAsked: boolean): BodyState {
  if (answer === null) return hasAsked ? { kind: "unanswered" } : { kind: "asking" };
  if (answer.failure !== undefined) return { kind: "refused", failure: answer.failure };
  if (readAsTeam(answer)) return { kind: "team", team: answer };
  return { kind: "absent" };
}

/** The body slot: one of the five states above, and nothing else decides which. */
function bodySlot(): OrcaNode {
  const state = bodyState(read(detail), read(asked));
  if (state.kind === "team") return <TeamBody team={state.team} />;
  if (state.kind === "refused") {
    return (
      <Callout tone="danger" title="The team file could not be read" icon="error">
        <Text>{clip(state.failure)}</Text>
      </Callout>
    );
  }
  if (state.kind === "absent") {
    return <EmptyState title="No team file" description="Point the plugin at a .team.json file and the team, its lead and its members appear here." icon="bot" />;
  }
  if (state.kind === "asking") {
    return <EmptyState title="Asking the worker" description="The panel has asked which team file the plugin resolves. What the worker answers appears here." icon="bot" />;
  }
  return (
    <EmptyState
      title="No answer about the team file"
      description="The panel asked which team file the plugin resolves, and that request did not answer. The reason is named above, and Refresh asks again."
      icon="bot"
    />
  );
}

function TeamBody({ team }: { team: TeamStatus & { path: string } }): OrcaNode {
  const blocking = team.issues.filter((issue) => issue.layer !== "unverified");
  const held = team.issues.filter((issue) => issue.layer === "unverified");
  const enabled = team.members.filter((member) => member.enabled).length;
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Heading level={1}>{clip(team.team ?? team.path)}</Heading>
        <Text muted>{clip(team.path)}</Text>
        {team.description === undefined ? null : <Text>{clip(team.description)}</Text>}
      </Stack>
      <LeadCard team={team} />
      <MembersCard team={team} enabled={enabled} />
      <ProblemCard blocking={blocking} />
      <HeldCard held={held} />
      <PrivacyCard />
    </Stack>
  );
}

function LeadCard({ team }: { team: TeamStatus }): OrcaNode {
  const lead = team.leadProfile;
  if (lead === undefined) return <Card title="Lead" description={clipProp(team.lead ?? "none")} />;
  return (
    <Card title="Lead" description={clipProp(lead.name)}>
      <KeyValue
        label="Lead"
        items={[
          { label: "Bot", value: clipProp(lead.bot), code: true },
          { label: "Agent", value: clipProp(lead.agent === "" ? "not chosen" : lead.agent) },
          { label: "Model", value: clipProp(lead.model === undefined ? "not chosen" : lead.model) },
          { label: "Dispatch skill", value: lead.dispatchSkill ? "installed" : "not installed" },
          { label: "Project mode", value: clipProp(lead.projectMode) },
        ]}
      />
      <Text muted>The lead's model is what the profile intends. Nothing a bot chat reports confirms it.</Text>
    </Card>
  );
}

function MembersCard({ team, enabled }: { team: TeamStatus; enabled: number }): OrcaNode {
  return (
    <Card title="Members" description={`${String(enabled)} of ${String(team.members.length)} shown to the lead`}>
      {/* `Table` cells hold text only (`TableCell`), so the enabled toggle and the status badge
          for each member ride in the control rows under the table rather than in a cell. */}
      <Table
        label="Team members"
        columns={MEMBER_COLUMNS}
        rows={sortedRows()}
        sort={read(memberSort)}
        onSortChange={(next) => set(memberSort, { column: sortColumn(next.column), direction: next.direction })}
      />
      <Stack gap="xs">
        {team.members.map((member, index) => {
          const badge = memberBadge(`members.${String(index)}`, member.enabled);
          return (
            <Row key={positionKey("control.members", index)} gap="sm" align="center" wrap>
              <Switch
                label={clipProp(member.name)}
                checked={member.enabled}
                disabled={read(busy)}
                onChange={(checked) => void setMember(member.name, checked)}
              />
              <Badge tone={badge.tone}>{badge.label}</Badge>
              <Text muted truncate>
                {member.whenToUse === "" ? "no whenToUse yet" : clip(member.whenToUse)}
              </Text>
            </Row>
          );
        })}
      </Stack>
    </Card>
  );
}

function ProblemCard({ blocking }: { blocking: readonly TeamStatusIssue[] }): OrcaNode {
  const count = blocking.length;
  return (
    <Card
      title="Problems"
      description={
        count === 0
          ? "nothing blocking a save"
          : `${String(count)} reported, ${String(blocking.filter((issue) => issue.layer === "structure").length)} of them blocking a save`
      }
    >
      {count === 0 ? (
        <Callout tone="success" title="No problems" icon="check">
          <Text>The structure rules found nothing in this file.</Text>
        </Callout>
      ) : (
        <Stack gap="xs">
          {blocking.map((issue, index) => (
            <Row key={positionKey("blocking", index)} gap="sm" align="start" wrap>
              <Badge tone={LAYER_TONE[issue.layer]}>{issue.layer}</Badge>
              <Text>{clip(`${issue.path}: ${issue.message}`)}</Text>
            </Row>
          ))}
        </Stack>
      )}
    </Card>
  );
}

function HeldCard({ held }: { held: readonly TeamStatusIssue[] }): OrcaNode {
  return (
    <Collapsible
      title="Held back from Import and Install"
      description={`${String(held.length)} this host could not answer, counted as no problem`}
      open={read(sections).held}
      onChange={(open) => set(sections, { ...read(sections), held: open })}
    >
      {held.length === 0 ? (
        <Text muted>Nothing is waiting on a fact this host cannot supply.</Text>
      ) : (
        <Stack gap="xs">
          {held.map((issue, index) => (
            <Row key={positionKey("held", index)} gap="sm" align="start" wrap>
              <Badge tone="neutral">unverified</Badge>
              <Text>{clip(`${issue.path}: ${issue.message}`)}</Text>
            </Row>
          ))}
        </Stack>
      )}
    </Collapsible>
  );
}

function PrivacyCard(): OrcaNode {
  const answer = read(scan);
  const decided = read(readiness);
  const grants = read(accepted);
  const possible = answer?.findings.filter((finding) => finding.tier === "possible").length ?? 0;
  return (
    <Collapsible
      title="Privacy before export"
      description={
        answer === null
          ? "not scanned yet"
          : `${String(answer.findings.length)} finding${answer.findings.length === 1 ? "" : "s"} in ${String(answer.fields)} field${answer.fields === 1 ? "" : "s"}`
      }
      open={read(sections).export}
      onChange={(open) => set(sections, { ...read(sections), export: open })}
    >
      {answer === null ? (
        <Text muted>Asking the worker to scan the text an export would carry.</Text>
      ) : answer.findings.length === 0 ? (
        <Callout tone="success" title="Nothing private found" icon="check">
          <Text>
            {String(answer.fields)} field{answer.fields === 1 ? "" : "s"} scanned
            {answer.unavailable.length === 0 ? "." : `, and these could not be checked here: ${clip(answer.unavailable.join(", "))}.`}
          </Text>
        </Callout>
      ) : (
        <Stack gap="sm">
          <List label="Privacy findings">
            {answer.findings.map((finding, index) => (
              <ListItem
                key={positionKey("finding", index)}
                title={clipProp(answer.lines[index] ?? `${finding.path}: ${String(finding.count)} ${finding.tier === "possible" ? "possible " : ""}${finding.rule}`)}
                description={
                  finding.tier === "possible"
                    ? "possible: a shape that is sometimes innocent. Accept it when this file may carry it."
                    : "This one is a credential format or a fact about this machine."
                }
              >
                {isGranted(grants, finding) ? (
                  <Badge tone="success">accepted</Badge>
                ) : (
                  <Button variant="ghost" size="sm" onPress={() => grant([acceptFinding(finding)])}>
                    Accept
                  </Button>
                )}
              </ListItem>
            ))}
          </List>
          {possible === 0 ? null : (
            <Button variant="outline" disabled={read(busy)} onPress={() => grant(acceptPossible(reportOf(answer)))}>
              Accept all possible findings
            </Button>
          )}
          <Text tone={decided === null ? undefined : decided.allowed ? "success" : "warning"}>
            {decided === null
              ? "The worker has not said whether an export may go ahead."
              : decided.allowed
                ? "The worker says every finding is accepted or removed: an export would be allowed."
                : `${String(decided.unresolved.length)} finding${decided.unresolved.length === 1 ? "" : "s"} still to decide.`}
          </Text>
          {answer.unavailable.length === 0 ? null : <Text muted>These could not be checked here: {clip(answer.unavailable.join(", "))}.</Text>}
        </Stack>
      )}
    </Collapsible>
  );
}

/** Whether the panel's own memory holds this finding's acceptance. Display only. */
function isGranted(grants: readonly ScrubAcceptance[], finding: ScrubFinding): boolean {
  return grants.some((each) => each.path === finding.path && each.rule === finding.rule && each.digest === finding.digest);
}
