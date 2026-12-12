// The panel: the owner's view of the team file the plugin resolves, and the one place
// every problem in it is listed.
//
// The panel holds no copy of the team. Every fact on screen came from a worker request, and
// where nothing has answered the screen says so, rather than claiming a state nobody established.
// The only change it can make is one press of Install answered by Confirm. The press asks the
// worker what would change and writes nothing; Confirm sends the draft back to the worker as one
// document, which revalidates and writes, and those same bytes then go to the lead's bot. A panel
// kept its own editable team would be a second copy of a file that is shared through git,
// and the two would disagree (brief 251-255, design part 4).
//
// The editable fields keep the same rule. The document the worker handed over is the source of
// every value, and the panel keeps one draft beside it: that document parsed, tied to the hash
// its bytes were read under, which every control edits. The panel never rebuilds a document from
// its own form, so a key no control shows survives a save unchanged. A value longer than the
// 1,024 characters a control may carry is drawn cut short and disabled, so a half of it can
// never be what a save writes back.
//
// One answer, two surfaces. The worker answers `agent-profiles.teamStatus` with a `TeamAnswer`
// and this panel switches on `answer.state`, one renderer per variant, so the words on screen
// follow from a tag the worker chose instead of from a shape the panel had to interpret. The
// status bar renders the same answer through `statusFrom`; neither surface prints the other's
// sentences. That separation is what five review rounds kept asking for: every rejection was a
// surface stating something the answer had not established, and a switch over a union cannot
// guess, because a variant that carries no path has no path to draw.
//
// Four claim classes are the ones that were got wrong, and each is now owned by exactly one
// state: absence may be claimed only in `none`, cleanliness only in a `team` with nothing
// counted, the problem count only from `WorkerStatus.problems` - the lines this panel lists and
// the bar numbers - and installation by no state at all, because nothing here installs anything.
// `src/shared/protocol.ts` states them beside the union they belong to. `dev/panel.check.ts`
// draws each of these states once, by hand, so a state that begins to claim more than it owns
// turns up as a line on the screen that nobody wrote.
//
// The panel keeps no record of how it drew itself. It holds no sort of its own, no word about
// which card was open, and no copy of the team: a panel that opens has been shown nothing.
//
// The panel's bundle stays a panel's bundle: every fact that needs the schema or the file system
// is asked of the worker, which is what keeps `dist/panel.mjs` well inside the 1 MiB one file may
// take in the browser sandbox (amendment 53).
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  Code,
  Collapsible,
  EmptyState,
  Grid,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  Row,
  Select,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Textarea,
  plugin,
  read,
  set,
  update,
} from "orca";
import type { OrcaNode, PanelContext } from "orca";
import {
  AGENT_CHOICES_REQUEST,
  BIND_COMMAND_REQUEST,
  BOT_INSTALL_REQUEST,
  BOT_CHOICES_REQUEST,
  FILE_LEFT_AS_IT_IS,
  isAimedPathRefusal,
  UNVERIFIED_WORD,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_CHANGED_EVENT,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  entryGroup,
  installBlockers,
  reportedCount,
  reportedIssues,
  type AimedPathRefusal,
  type SaveDocumentInput,
  type TeamAnswer,
  type TeamList,
  type TargetedRequest,
  type TeamRequestTarget,
  type TeamStatusIssue,
  type AgentChoices,
  type BindCommandAnswer,
  type BotChoice,
  type BotChoices,
  type BotInstallAnswer,
  type BotInstallFile,
  type BotInstallInput,
  type SetMemberResult,
  type TeamDocumentAnswer,
  type WorkerStatus,
} from "../shared/protocol.ts";
import { TEAM_FILE_SUFFIX } from "../shared/paths.ts";
import { PRIMARY_BUTTON, REMOVE_BUTTON, SECONDARY_BUTTON } from "../shared/button-theme.ts";

import {
  appendFallback,
  applyEdit,
  changesFor,
  deleteFallback,
  dropSection,
  fallbackCovers,
  fallbackEntries,
  fieldWords,
  holderFor,
  leadBlock,
  memberEntries,
  setFallbackCover,
  teamBlock,
  type Change,
  type FieldBlock,
  type FieldSection,
  type TeamField,
} from "./team-form.ts";

import { openNewTeamSection, NewTeamSection, resetNewTeam } from "./new-team.tsx";
import {
  CHECK_MEMBERS_MEMBER,
  CHECK_MEMBERS_SCREEN,
  CHECK_NEW_TEAM_SCREEN,
  CHECK_SCREEN_KEY,
} from "./check-screen.ts";
// ---------------------------------------------------------------------------
// State. The screen is rebuilt from the worker's answers, and the one value here that outlives
// the panel is the path of the last Open.
// ---------------------------------------------------------------------------
/**
 * A line the panel has to say about a request, and which of the two things happened. A worker
 * that did not answer and a worker that answered and refused are different facts about the
 * plugin, and a person deciding what to do next needs them kept apart.
 */
type Notice = { kind: "unanswered" | "refused" | "dropped"; line: string };

const status = atom<WorkerStatus | null>(null);
const listing = atom<TeamList | null>(null);
const detail = atom<TeamAnswer | null>(null);
/**
 * The bind command for the file on screen, as the worker composed it. The panel draws these
 * strings and composes none of them: the paths, the bot and the server the line starts are facts
 * about the owner's disk that only the worker reads. It travels with the file, so an edit nobody
 * saved leaves it alone and a save, which is when the bytes change, is when it is asked again.
 * An unanswered request keeps the atom null, and a state with no command draws no command.
 */
const bind = atom<BindCommandAnswer | null>(null);
const botInstall = atom<BotInstallAnswer | null>(null);
/**
 * The bot that already holds the team the screen is reading, and the bytes that answer was given
 * about. The panel asks this of the worker itself - once each time it comes to hold a file, on
 * opening a team, on Reload, and once after an install - because the press that would find the
 * same fact out is a press that writes nothing, and a person should not have to spend it to learn
 * that the bot is configured. The answer names the bot the way its owner named it, so the card can
 * say who has the team without a bot id.
 *
 * No answer is no claim: a question the worker never answered, an answer about bytes nobody is
 * looking at now, and a screen holding edits are each a reason to leave the press standing ready
 * and the card silent. Only the worker's own "these bytes change nothing" takes the press away.
 */
const botHoldsTeam = atom<{ against: string; bot: string; botName: string } | null>(null);
/**
 * What this computer can offer a profile, as the worker's last host gather answered it:
 * the installed agents, each with the models and efforts it offers. The panel asks no host
 * command of its own; `agentChoices` is the panel's only window onto the host, and it is
 * asked with every other request. No answer keeps the agent, model and effort fields as the
 * boxes they are until an answer arrives; an answer of `failed` says why in the worker's own
 * reason.
 */
const agentChoices = atom<AgentChoices | null>(null);
/**
 * The owner's bots, as the worker's reading of `orca-ide bot list` answered them: each with the
 * id a team file holds in `lead.bot` and the name Orca shows for it. The panel asks no bot
 * command of its own; `botChoices` is its only window onto the bot list, and it is asked with
 * every other request, so a Reload asks the listing again. No answer keeps the Bot field the box
 * it is until an answer arrives, and an answer of `failed` says why in the worker's own reason.
 */
const botChoices = atom<BotChoices | null>(null);
/**
 * The field paths whose picker stands on "Other…", which is when the typed box below it is
 * drawn. Memory scope, like the tab and the picked member: which box somebody opened belongs
 * to the panel that opened it, and a remembered one would be a gesture nobody made.
 */
const openEnded = atom<string[]>([]);
/**
 * The nested sections a person has opened, each named by the document path of the object it edits.
 * Memory scope, like the picker's typed boxes and the picked member: which handle somebody pressed
 * belongs to the panel that pressed it, and a section the last panel left open is a gesture nobody
 * has made in this one.
 */
const openSections = atom<string[]>([]);
/**
 * The document the worker handed over for the file on screen, kept as it came:
 * read from, and the form's controls are filled from that text. `unavailable` is the worker
 * saying there are no such bytes, and its reason is what the screen says in the form's place.
 * An unanswered request keeps the atom null.
 */
const document = atom<TeamDocumentAnswer | null>(null);
/** The draft: the opened document parsed, which every control edits. */
type Draft = {
  /** The file and the bytes the draft was made from, as `path|hash`. A draft belongs to these bytes alone. */
  against: string;
  /** The aim the document was read under, which is the aim a save is addressed to. */
  aim: TeamRequestTarget | undefined;
  /** The file's own parse, which the draft is set against to list the changes. */
  file: Record<string, unknown>;
  /** The document a save would send. Edits make a new object, so a render never sees one half changed. */
  doc: Record<string, unknown>;
  /** For each member of `doc`, the member of `file` it is, or `null` for one added. */
  origin: readonly (number | null)[];
};
/**
 * The draft of the document on screen, or nothing when there is no document to edit. It is not
 * persisted: an edit nobody saved is not a preference, and a remembered one would be an act
 * repeated without anyone doing it.
 */
const draft = atom<Draft | null>(null);
/** What the last save did, `saved` or `unchanged`, until the next edit or another file replaces it. */
const saveResult = atom<"saved" | "unchanged" | null>(null);
/**
 * Whether a save is out with the worker. The panel's own `busy` says a request is
 * outstanding, and a second press has to send nothing while the first is being answered,
 * which is a fact about one gesture rather than about the screen being busy.
 */
let saving = false;
/**
 * Whether this mount has yet placed the tab a file that is not a team opens on. Placed once, on the
 * first answer: after that the tab the person stands on is the fact that decides, so a refresh does
 * not walk them off it.
 */
let tabPlaced = false;
const notice = atom<Notice[]>([]);
/**
 * The lines the panel has to say about edits it dropped. A field the person changed
 * is their own work, and a screen that quietly refills it from new bytes would lose
 * that work without a word, so the count is said once, above the body.
 */
const droppedEdits = atom<Notice[]>([]);
/** Whether the team-file request has come back, answered or not. It is what keeps "I have heard
 * nothing about a team file" from quietly becoming "there is no team file". */
const asked = atom(false);
const busy = atom(false);
// The three tabs, by the values the strip carries. The header's folder button moves the screen to
// File & setup, so a tab is a value the panel sets and not only one the person picks.
const TAB_TEAM = "team";
const TAB_MEMBERS = "members";
const TAB_FILE = "file";
/**
 * The tab the person is on. An atom and not a `defaultValue`: the header's folder button has to
 * be able to move the screen to File & setup, and a tab strip that holds its own selection cannot
 * be moved. Nothing about it is persisted; a panel that opens has been shown nothing, and a
 * remembered tab would be a choice somebody else made. The first answer that says the file is not a
 * team moves the screen to File & setup once, because the one thing a person can still do there is
 * name another file; after that move their own choice of tab stands.
 */
const tab = atom<string>(TAB_TEAM);
/**
 * Which member of the draft the Members tab is editing. Memory scope, like the tab: which member a
 * person last picked belongs to the panel that picked it, and a remembered pick would name a member
 * of a file this panel has not read. Nothing here is trusted to be inside the list: the
 * roster is what decides, through `chosenMember`, so an add or a remove can never leave the editor
 * beside a member that is not there.
 */
const member = atom(0);
// The path the person typed and the path actually in force are kept apart on purpose.
// `targetDraft` is what the box shows, which changes under every keystroke; `target` is what the
// last press of Open settled on, and it is the only one requests carry. A screen that asked
// after the draft would answer a question half-typed, and a person editing the box would watch
// the roster change under their cursor with no way to tell which file the lines described.
//
// The path the last Open settled on is kept, so leaving the plugin screen and coming back finds
// the same team rather than an empty panel. `openedTeamFile` is the one value in this panel that
// outlives it, and a panel that opens reads the path back into the box and asks about that file.
// Only a press of Open is a choice of a file, so half-typed text is never kept. What the
// remembered file turns out to hold is said exactly as for a path typed now: the worker's answer
// names a file that has moved or gone, and an empty key leaves the plugin's own search in force,
// which is what an Open with an empty box restores.
const targetDraft = atom("");
const target = atom<TeamRequestTarget | undefined>(undefined);
const startingTeam = atom(true);
let restoringTeam = false;
/** The key the path of the last Open is kept under. The next panel of this plugin opens on it. */
export const OPENED_TEAM_FILE_KEY = "openedTeamFile";
const openedTeamFile = atom<string>(OPENED_TEAM_FILE_KEY, "", { persist: "plugin" });
/**
 * The files opened most recently, newest first, in the plugin's own storage beside the last Open's
 * path. The Team file card's picker offers these with the team files the worker listed, so a file
 * reached from an earlier panel is still chosen after the search has moved on. Only a file the
 * worker handed over is written here: a path `Open` refused never joins it.
 */
export const RECENT_TEAM_FILES_KEY = "recentTeamFiles";

/** How many of the files opened most recently the picker keeps offering. */
const RECENT_TEAM_FILES = 5;

const recentTeamFiles = atom<string[]>(RECENT_TEAM_FILES_KEY, [], { persist: "plugin" });
/**
 * The screen a check fixture asks to be drawn. `orca plugin check` mounts the panel and reads what
 * it draws without pressing anything, and the new-team box is a press, so the fixture names the
 * screen here and `setup` opens it. Nothing in Orca writes the key, and a mount that reads it
 * clears it: an ordinary panel, and every mount after the seeded one, starts with the box closed
 * and nothing asked.
 */
const checkScreen = atom<string>(CHECK_SCREEN_KEY, "", { persist: "storage" });

/**
 * The screen this mount was seeded with, and nothing for the next one. The clear is what keeps the
 * seam to the one mount that asked: the panel that follows a seeded one reads an empty key, so its
 * box is closed and nothing has been asked of the worker.
 */
function takeCheckScreen(): string {
  const screen = read(checkScreen);
  if (screen !== "") set(checkScreen, "");
  return screen;
}

/** Aborts the panel's outstanding requests when Orca closes it. */
let signal: AbortSignal | undefined;

/**
 * Two host limits, two different failures, both reached only by a person typing a long value
 * into a team file. A text node over 16 KiB refuses the whole render ("text is too long"), so
 * every text child is clipped here at 3000 characters, which is under the limit even where one
 * character costs four bytes. A string a component *carries as a prop* has a far tighter limit
 * of 1,024 characters, and it fails worse: an oversized prop is not dropped on its own. A whole
 * set of rows can be discarded and Orca draws a placeholder in their place, and an oversized
 * ListItem key refuses the render outright. So props - cells, labels, keys, titles, descriptions, values -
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
 * puts its failure into `notice` instead. The answer comes back to the caller as well, so a
 * gesture that has to act on what the worker said can tell an answer apart from silence.
 */
async function ask<T>(name: string, run: () => Promise<T>, put: (value: T) => void): Promise<T | undefined> {
  try {
    const answer = await run();
    put(answer);
    return answer;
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
    return undefined;
  }
}

const options = () => (signal === undefined ? undefined : { signal });

/**
 * The aim as a request carries it: a `target` field on the input, absent rather than empty when
 * the person has named nothing. Absent matters - an input that always carried the field would
 * make every request on this screen an aimed one, and the search the worker runs when nobody
 * aims it would never happen.
 */
function requested(): TargetedRequest | undefined {
  const typed = read(target);
  return typed === undefined ? undefined : { target: typed };
}

/** The draft for bytes the worker handed over: their parse, with every member the file's own. */
function freshDraft(next: TeamDocumentAnswer & { state: "document" }, aim: TeamRequestTarget | undefined): Draft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(next.text);
  } catch {
    // The worker read bytes this screen cannot read as a team: nothing here can say
    // what they hold, so no field is offered and the lists above stay the account.
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const file = parsed as Record<string, unknown>;
  const members = file["members"];
  const origin = Array.isArray(members) ? members.map((_, index) => index) : [];
  return { against: `${next.path}|${next.hash}`, aim, file, doc: structuredClone(file), origin };
}

/**
 * Record a file the person opened, newest first, for the picker on the Team file card. The worker
 * handing its bytes over is what makes a file an opened one, so the answer that carries no bytes -
 * a path `Open` refused - never puts a path here.
 */
function rememberRecentTeamFile(path: string): void {
  update(recentTeamFiles, (held) => [path, ...held.filter((each) => each !== path)].slice(0, RECENT_TEAM_FILES));
}

/** Forget only recent paths the worker confirms are absent. */
async function pruneMissingRecentFiles(known: TeamList | null): Promise<void> {
  const paths = read(recentTeamFiles);
  const missing = await Promise.all(paths.map(async (path): Promise<string | null> => {
    try {
      const answer = known?.aimed?.path === path
        ? known
        : await plugin.request(TEAM_LIST_REQUEST, { target: { path } }, options());
      return answer.aimed?.path === path && answer.aimed.reason === "no file at this path" ? path : null;
    } catch {
      return null;
    }
  }));
  const absent = new Set(missing.filter((path): path is string => path !== null));
  if (absent.size > 0) update(recentTeamFiles, (held) => held.filter((path) => !absent.has(path)));
}

/**
 * The document answer the panel keeps, and the one place a draft is replaced.
 *
 * A draft belongs to the bytes it was made from. Another file, or the same file as it now
 * stands under a different hash, is another document, and its own text is what the fields must
 * hold: the draft goes, and the count of its changes is said, because work lost quietly is
 * work nobody can recover. The same document again - a refresh of bytes nobody rewrote -
 * keeps the draft exactly as it is. `aim` is the aim the answer was asked under.
 */
function keepDocument(next: TeamDocumentAnswer, aim: TeamRequestTarget | undefined): void {
  const held = read(draft);
  set(document, next);
  // Bytes the worker handed over are an opened file. A refusal answers for the path it was asked
  // about and carries none, so a path `Open` refused never joins the files opened most recently.
  if (next.state === "document") rememberRecentTeamFile(next.path);
  const against = next.state === "document" ? `${next.path}|${next.hash}` : null;
  if (held !== null && held.against === against) {
    // The same bytes, asked for again: the draft stays, and a save follows the latest aim that reached them.
    if (held.aim?.path !== aim?.path) set(draft, { ...held, aim });
    return;
  }
  const lost = held === null ? 0 : changesFor(held.file, held.doc, held.origin).length;
  set(draft, next.state === "document" ? freshDraft(next, aim) : null);
  if (held !== null) set(saveResult, null);
  if (lost === 0) return;
  set(droppedEdits, [
    ...read(droppedEdits),
    {
      kind: "dropped",
      line: `${String(lost)} ${lost === 1 ? "edit was" : "edits were"} dropped: the screen now holds what the file says, not what you typed.`,
    },
  ]);
}

/**
 * Take down every line this screen drew about a press: a save the worker refused, a request nobody
 * answered, and the install answer with what it did or did not do. Each of those speaks about one
 * gesture that is over, and a line left standing after the person has moved on reads as a problem
 * the file still has. What the check says about the file is not one of these: its own list is the
 * check's to keep, and it stands until the check says otherwise.
 */
function clearActionErrors(): void {
  set(notice, []);
  set(botInstall, null);
}

/**
 * Put the draft back to the bytes it was read from, and take down every line the panel drew about
 * a press. The file is untouched; the fields show what it says, and the refusal of the save that
 * was not made goes with the change it refused.
 */
export function discardDraft(): void {
  // Every line about a press goes, whether or not there is a draft to put back: a request nobody
  // answered left a line behind and no change, and this is the press that puts the screen back.
  clearActionErrors();
  const opened = read(document);
  const held = read(draft);
  if (held === null || opened === null || opened.state !== "document") return;
  set(draft, freshDraft(opened, held.aim));
  set(saveResult, null);
  set(openEnded, []);
  const members = opened.state === "document" ? read(draft)?.doc["members"] : undefined;
  if (Array.isArray(members)) set(member, Math.max(0, Math.min(read(member), members.length - 1)));
}

/** What the last save did, for the callout that reports it; nothing before a save and after the next edit. */
export function lastSave(): "saved" | "unchanged" | null {
  return read(saveResult);
}

/**
 * Change the draft through `change`, which edits a copy; the copy replaces the draft whole. The
 * press an error spoke about is over the moment the person edits, so the error goes with it.
 */
function editDraft(change: (doc: Record<string, unknown>, origin: (number | null)[]) => boolean): boolean {
  const held = read(draft);
  if (held === null) return false;
  const doc = structuredClone(held.doc);
  const origin = [...held.origin];
  if (!change(doc, origin)) return false;
  set(draft, { ...held, doc, origin });
  set(saveResult, null);
  clearActionErrors();
  return true;
}

/**
 * Add a member to the draft: a name, an empty `whenToUse` and `agent`, and no writing. The
 * schema refuses it until the person fills in the two, and Save says so. Gives the new member's
 * place in the list, or nothing when the document holds no member list to add to.
 *
 * The member that went on the end is the one the Members tab edits: whoever asked for a member has a
 * name and a sentence to write next, and making them find the new member in the picker first would
 * be a second press for what their first press already said.
 */
export function addMember(): number | null {
  let at: number | null = null;
  editDraft((doc, origin) => {
    const members = doc["members"];
    if (!Array.isArray(members)) return false;
    at = members.push({ name: "New member", whenToUse: "", agent: "", writes: false }) - 1;
    origin.push(null);
    return true;
  });
  if (at === null) return null;
  set(member, at);
  return at;
}

/**
 * Take one member out of the draft. The last member stays, because the schema needs one. The
 * member's values leave with it; no other member takes them over.
 *
 * What is left of the list then decides who is edited: the member that stood below takes its place in
 * the picker, and a member taken off the end leaves the tab on the list's last member.
 */
export function removeMember(index: number): boolean {
  let left = 0;
  const removed = editDraft((doc, origin) => {
    const members = doc["members"];
    if (!Array.isArray(members) || members.length <= 1 || !Number.isInteger(index) || index < 0 || index >= members.length) return false;
    members.splice(index, 1);
    origin.splice(index, 1);
    left = members.length;
    return true;
  });
  if (!removed) return false;
  set(member, Math.max(0, Math.min(read(member), left - 1)));
  return true;
}

/** Put a new team-level fallback on the end of the draft's list. Gives its place, or nothing when the
 *  file holds a `fallbacks` key that is not a list. */
export function addFallback(): number | null {
  let at: number | null = null;
  editDraft((doc) => {
    at = appendFallback(doc);
    return at !== null;
  });
  return at;
}

/** Take the team-level fallback at `index` out of the draft. */
export function removeFallback(index: number): boolean {
  return editDraft((doc) => deleteFallback(doc, index));
}

/** Tick or untick one member in the `for` of the team-level fallback at `index`. */
export function coverFallback(index: number, name: string, covered: boolean): boolean {
  return editDraft((doc) => setFallbackCover(doc, index, name, covered));
}

async function load(): Promise<void> {
  const restoring = restoringTeam;
  restoringTeam = false;
  // The one target every request on this screen is made against, read once. Read per request
  // and the header, the listing and the fields would answer for whatever the box happened
  // to hold as each of them happened to fire. Wrapped once here,
  // because a request asks for a target as a field of its input and not as the input itself.
  const aimed = requested();
  // An aim is part of the question, so asking again with one is asking the same question again:
  // the lines naming a request that failed are about a request now retried, and whatever still
  // fails re-adds its own line as it fails.
  set(notice, []);
  set(droppedEdits, []);
  set(botInstall, null);
  set(busy, true);
  try {
    await Promise.all([
      ask(STATUS_REQUEST, () => plugin.request(STATUS_REQUEST, aimed, options()), (next) => set(status, next)),
      ask(TEAM_LIST_REQUEST, () => plugin.request(TEAM_LIST_REQUEST, aimed, options()), (next) => set(listing, next)),
      ask(TEAM_STATUS_REQUEST, () => plugin.request(TEAM_STATUS_REQUEST, aimed, options()), (next) => set(detail, next)),
      ask(TEAM_DOCUMENT_REQUEST, () => plugin.request(TEAM_DOCUMENT_REQUEST, aimed, options()), (next) => keepDocument(next, aimed?.target)),
      // The command the owner pastes to bind the lead is asked of the same file as everything else
      // on this screen, so the line and the fields above it cannot end up describing two files.
      ask(BIND_COMMAND_REQUEST, () => plugin.request(BIND_COMMAND_REQUEST, aimed, options()), (next) => set(bind, next)),
      // The agent, model and effort pickers draw from the worker's last host gather; the panel
      // asks the host through no door but this one.
      ask(AGENT_CHOICES_REQUEST, () => plugin.request(AGENT_CHOICES_REQUEST, undefined, options()), (next) => set(agentChoices, next)),
      // The Bot picker draws from the worker's reading of the owner's bot list, which the panel
      // reaches through no door but this one, so a Reload re-reads the listing with the file.
      ask(BOT_CHOICES_REQUEST, () => plugin.request(BOT_CHOICES_REQUEST, undefined, options()), (next) => set(botChoices, next)),
    ]);
    const known = read(listing);
    if (restoring && known?.aimed?.reason === "no file at this path") {
      set(startingTeam, true);
      openNewTeamSection(ask, options);
      await ask(TEAM_LIST_REQUEST, () => plugin.request(TEAM_LIST_REQUEST, undefined, options()), (next) => set(listing, next));
    }
    await pruneMissingRecentFiles(known);
    // With the file in hand, the panel asks its own read-only question about it. It waits for the
    // answers above because the bytes the document hands over are the bytes the question is about.
    await askBotHoldsTeam();
  } finally {
    // Every request has come back by now, answered or not, which is what lets the body tell
    // "still waiting" apart from "asked and got nothing".
    set(asked, true);
    // The card draws one box and no line of its own about the path, so the file the screen is
    // reading names itself in that box. Only an empty box is filled: text a person is working on is
    // left exactly as they left it, and pressing Open is what settles on it.
    if (read(targetDraft) === "") {
      const found = openPath();
      if (found !== null) set(targetDraft, found);
    }
    const answer = read(detail);
    if (!tabPlaced && answer !== null) {
      tabPlaced = true;
      // A file that is not a team opens on File & setup, where the box that names another file
      // sits. Only while the panel still stands where `setup` left it: a person who has since
      // chosen a tab chose it knowing what the screen holds.
      if (answer.state !== "team" && read(tab) === TAB_TEAM) set(tab, TAB_FILE);
    }
    set(busy, false);
  }
}

/**
 * Aim the screen at a file it has just learned about, exactly as a press of Open aims it at a path a
 * person typed: the box shows that path, the requests carry it, and the next panel of this plugin
 * opens on it. The create that answers `saved` hands back the file it put down, so the fields, the
 * the header, the listing and the remembered file all move to the new team at once, and nobody has to type the
 * path they just named into a second box.
 */
function openTeamFile(path: string): void {
  set(startingTeam, false);
  set(targetDraft, path);
  set(target, { path });
  set(openedTeamFile, path);
  // Choosing a file is choosing a team to read, so the screen lands on the team it just opened
  // rather than leaving the person on the tab they pressed from.
  set(tab, TAB_TEAM);
  void load();
}

/**
 * The one mutation the panel offers, and the only thing that establishes the `write` claim class.
 *
 * One press sends one `saveDocument`: the draft, the aim its document was read under, and the
 * hash of the bytes it was made from. The hash is the one the person was looking at and never
 * one taken at the press, because the save is an answer about the bytes they read. A draft that
 * is not for the document on screen sends nothing. `saved` and `unchanged` confirm the worker put
 * those bytes through the one write path and read the file back from disk, so the draft has done
 * its work: it is replaced by a draft of what the worker found, and the answer is kept for the
 * callout that reports the write. `refused` is the worker answering and declining, which is an answer and not a
 * breakdown, and a request nobody answered is neither: either way the draft stays as it is.
 * Nothing more is confirmed: whether the lead will now see a member is bot wiring this
 * branch does not have, and the read validates without host facts, so no line on this screen may
 * claim an agent exists.
 *
 * A refusal is the worker answering, so its reason joins the lines that name the requests that
 * failed, which is where every refused save is drawn. The install press does not also print it on
 * its own card: one sentence, in one place, on one screen.
 */
async function saveDraft(): Promise<SetMemberResult | undefined> {
  // A press while a save is out with the worker sends nothing. The file is already being
  // replaced by the bytes the person meant, and writing them again would be one act done
  // twice, with two answers to show for it.
  if (saving) return undefined;
  const held = read(draft);
  const opened = read(document);
  if (held === null || opened === null || opened.state !== "document") return undefined;
  if (held.against !== `${opened.path}|${opened.hash}`) return undefined;
  if (changesFor(held.file, held.doc, held.origin).length === 0) return undefined;
  // The write is addressed to the file the draft was read from. Sent wherever the worker's own
  // search lands, it would edit a file this person is not looking at and bring back that other
  // file's own answer to prove it.
  const input: SaveDocumentInput = { baseHash: opened.hash, doc: held.doc, ...(held.aim === undefined ? {} : { target: held.aim }) };
  set(busy, true);
  saving = true;
  let result: SetMemberResult | undefined;
  try {
    result = await ask(SAVE_DOCUMENT_REQUEST, () => plugin.request(SAVE_DOCUMENT_REQUEST, input, options()), (answer) => {
      set(detail, answer.team);
      // A refusal is an answer, so it does not join the lines that say nobody answered; lines
      // from an earlier attempt at the same change are replaced, and nothing else is.
      const kept = read(notice).filter((each) => each.kind !== "refused");
      set(notice, answer.status === "refused" ? [...kept, { kind: "refused" as const, line: clip(answer.reason ?? "the worker refused the save") }] : kept);
    });
    // The file holds those bytes now, so the screen stops calling them a change and asks the
    // worker what the file says. A refusal keeps the draft: the file is as it was.
    if (result !== undefined && result.status !== "refused") {
      set(draft, null);
      set(botInstall, null);
      set(saveResult, result.status);
      const reread = held.aim === undefined ? undefined : { target: held.aim };
      await ask(TEAM_DOCUMENT_REQUEST, () => plugin.request(TEAM_DOCUMENT_REQUEST, reread, options()), (next) => keepDocument(next, held.aim));
      // Those bytes are what the bind command describes, so the line the owner would paste is a
      // different line now: it names the lead bot the file holds after the write, not the one the
      // person typed at the screen. A refusal wrote nothing, and is not re-asked.
      await ask(BIND_COMMAND_REQUEST, () => plugin.request(BIND_COMMAND_REQUEST, reread, options()), (next) => set(bind, next));
    }
  } finally {
    saving = false;
    set(busy, false);
  }
  return result;
}

/**
 * The one request an Install press makes, and the answer it draws on the card.
 *
 * A press while another request is out with the worker sends nothing: two answers arriving for two
 * presses of one button would leave the card describing a plan nobody is looking at.
 */
async function askBotInstall(input: BotInstallInput): Promise<BotInstallAnswer | undefined> {
  if (read(busy) || saving) return undefined;
  set(busy, true);
  let answer: BotInstallAnswer | undefined;
  try {
    answer = await ask(BOT_INSTALL_REQUEST, () => plugin.request(BOT_INSTALL_REQUEST, input, options()), (next) => set(botInstall, next));
  } finally {
    set(busy, false);
  }
  return answer;
}

/**
 * The one question the panel asks for itself: would a press of Install change anything at all?
 *
 * The worker's `confirm` answers this and writes nothing, so the card can say the bot already has
 * this team before anyone spends a press finding it out, and the press can stand disabled while
 * that is what the worker says. It travels without a document because the bytes it speaks for are
 * the ones on disk: a screen holding edits would install something the file does not say yet, so
 * its answer is no answer and the question is not asked. With no bot chosen there is no folder to
 * look in, so nothing is asked either.
 *
 * A question the worker did not answer is not a fault in the file, so it is not added to the lines
 * that name failed requests: the press simply stays ready, which is what the screen did before it
 * ever asked.
 */
async function askBotHoldsTeam(): Promise<void> {
  set(botHoldsTeam, null);
  const opened = read(document);
  const held = read(draft);
  if (opened === null || opened.state !== "document" || held === null) return;
  const against = `${opened.path}|${opened.hash}`;
  if (held.against !== against || changesFor(held.file, held.doc, held.origin).length > 0) return;
  if (chosenBot() === "") return;
  const target = held.aim === undefined ? { path: opened.path } : held.aim;
  let answer: BotInstallAnswer | undefined;
  try {
    answer = await plugin.request(BOT_INSTALL_REQUEST, { action: "confirm", target }, options());
  } catch {
    return;
  }
  if (answer === undefined || answer.state !== "confirm" || !nothingWouldChange(answer)) return;
  // The bytes are named at the answer, so an answer that arrives after the screen moved on to
  // another file describes a file nobody is looking at and is read as no answer at all.
  set(botHoldsTeam, { against, bot: answer.bot, botName: answer.botName });
}

/**
 * One press of Install: ask the worker which files these bytes would put down, and draw the short
 * list for the owner to confirm. This press writes nothing; `confirmInstall` is the write.
 *
 * The document travels with the press when the screen holds edits, so the list speaks of what the
 * person typed rather than of the file an earlier save left behind. With nothing held, nothing
 * travels beside the file's own name, and the confirm then reads exactly what the install reads.
 */
async function requestInstall(): Promise<void> {
  const opened = read(document);
  const held = read(draft);
  if (opened === null || opened.state !== "document" || held === null) return;
  // With no bot chosen there is no folder to ask the worker about, so the press sends no request;
  // the button stands disabled for the same reason, and a hint beside it says what is missing.
  if (chosenBot() === "") return;
  if (held.against !== `${opened.path}|${opened.hash}`) return;
  const target = held.aim === undefined ? { path: opened.path } : held.aim;
  await askBotInstall(
    changesFor(held.file, held.doc, held.origin).length > 0
      ? { action: "confirm", doc: held.doc, baseHash: opened.hash, target }
      : { action: "confirm", target },
  );
}

/**
 * One press of Confirm: the team file first, then the bot.
 *
 * The draft goes to disk through `saveDraft`, and the install is asked only once that write has been
 * answered, so the file the bot's copy is made from is the file the person was shown. A refused save
 * installs nothing: the worker's own reason joins the lines that name the requests that failed, and
 * the confirm comes down. Where the screen held no edit nothing is written at all and the install
 * speaks for the file as it stands. A save that nobody answered is not a save that worked, so no
 * install follows it either.
 */
async function confirmInstall(): Promise<void> {
  const asked = read(botInstall);
  if (asked === null || asked.state !== "confirm") return;
  const opened = read(document);
  const held = read(draft);
  if (opened === null || opened.state !== "document" || held === null) return;
  if (held.against !== `${opened.path}|${opened.hash}`) return;
  // The aim is read before the write: the save re-reads the document behind it, and the install is
  // about the file this press started from.
  const target = held.aim === undefined ? { path: opened.path } : held.aim;
  let said: string | undefined;
  if (changesFor(held.file, held.doc, held.origin).length > 0) {
    const saved = await saveDraft();
    if (saved === undefined) return;
    if (saved.status === "refused") {
      // The worker declined the write, so nothing of this press reaches the bot and no install is
      // asked for. The reason is the save's own, drawn where every refused save is drawn; the
      // confirm the person answered is taken down, because the plan it listed can no longer happen.
      set(botInstall, null);
      return;
    }
    said = saved.status === "saved"
      ? "The team file was saved; the install failed: "
      : "The team file already held these bytes; the install failed: ";
  }
  const answer = await askBotInstall({ action: "install", confirmHash: asked.confirmHash, target });
  // Half an act is the one thing this screen may not leave implied: the worker answered the save,
  // so its own words say which half landed before the install stopped.
  if (said !== undefined && (answer?.state === "partial" || answer?.state === "refused")) {
    set(botInstall, { ...answer, reason: `${said}${answer.reason}` });
  }
  // The bot holds these bytes now, so the panel asks its own question again: the answer is what
  // keeps the press disabled, in the worker's words rather than this screen's memory of a press.
  if (answer?.state === "installed") await askBotHoldsTeam();
}
// ---------------------------------------------------------------------------
// The drawing.
// ---------------------------------------------------------------------------

export function setup(ctx: PanelContext): () => void {
  signal = ctx.signal;
  // A run starts with no edits and ends with no edits, so the panel that opens next is never
  // the panel that was closed still holding what somebody typed into it.
  set(draft, null);
  set(saveResult, null);
  // and with no standing claim about a bot: which bot holds which bytes is a fact this run has to
  // ask about, and a remembered one would be the previous panel's answer about a file this one has
  // not read.
  set(botHoldsTeam, null);
  // A run also starts on the Team tab: which tab a person left open belongs to the panel that was
  // closed, not to the one that opens.
  set(tab, TAB_TEAM);
  tabPlaced = false;
  // and on the first member, for the same reason: the member somebody last picked is not a fact this
  // run has earned.
  set(member, 0);
  // and with no picker standing on "Other…": a typed box the last panel opened is not a
  // gesture this run has earned either.
  set(openEnded, []);
  // and with every nested section shut, for the same reason: an open Fallback section is a handle
  // the panel that was just closed pressed, not this one.
  set(openSections, []);
  // A new run starts with no preset or half-finished order.
  resetNewTeam();
  // One screen is a press rather than a reading, and `orca plugin check` sends no gestures: a
  // fixture that named it in the plugin's storage is mounted with the new-team box open, asked
  // for its listing exactly as the press asks. Nothing in Orca writes that key, and the read
  // clears it, so no ordinary panel and no later mount arrives this way.
  const seeded = takeCheckScreen();
  if (seeded === CHECK_NEW_TEAM_SCREEN) {
    openNewTeamSection(ask, options);
  } else if (seeded === CHECK_MEMBERS_SCREEN) {
    // The same for the two gestures that pick a member out of the roster: the tab, then the picker.
    // The member named here is the one the printed screen is meant to be editing, and `chosenMember`
    // keeps it inside whatever list the worker's answer turns out to hold.
    set(tab, TAB_MEMBERS);
    set(member, CHECK_MEMBERS_MEMBER);
  }
  // The file the last Open settled on is the file this panel reads, so coming back to the plugin
  // screen shows that team again. An empty key or a missing remembered file opens the start screen.
  const remembered = read(openedTeamFile).trim();
  restoringTeam = remembered !== "";
  set(startingTeam, remembered === "" || seeded === CHECK_NEW_TEAM_SCREEN);
  set(targetDraft, remembered);
  set(target, remembered === "" ? undefined : { path: remembered });
  if (read(startingTeam)) openNewTeamSection(ask, options);
  // The worker writes a team file and posts this; the panel re-reads rather than keeping the
  // answer it already had, so two panels and the MCP server all see one file.
  ctx.subscriptions.push(plugin.on(TEAM_CHANGED_EVENT, () => void load()));
  void load();
  return () => set(draft, null);
}

export default function Panel(): OrcaNode {
  if (read(startingTeam)) {
    const known = read(listing);
    return (
      <Stack gap="md">
        <NewTeamSection ask={ask} options={options} openFile={openTeamFile} hideTeam />
        {known === null ? null : filePicker(known)}
      </Stack>
    );
  }
  return (
    <Stack gap="md">
      {headerCard()}
      {problemsCallout()}
      {saveCallout()}
      {notices()}
      {bodySlot()}
    </Stack>
  );
}

/** What the header says for its name when the worker has named no team. */
const PANEL_TITLE = "Agent Profiles";

/**
 * The header's one badge, from the count the worker made and the answer's tag, and nothing else.
 *
 * The digit is `WorkerStatus.problems.length`, the same list the callout under the header draws,
 * so one screen cannot show four problems while the bar numbers three. Where nothing was counted
 * the badge says the state's own name instead, and `success` belongs to exactly one reading: a
 * team the rules had nothing to say about at all. Entries the rules reported without refusing are
 * amber, because a green badge above them is a verdict of clean that no check handed over.
 * Entries this host could not answer for do not touch the badge at all, in digit or in word: the
 * owner's rule is that each is listed once, with the reason the worker gave, on File & setup, and
 * no other surface of this panel numbers them.
 */
function statusBadge(): OrcaNode {
  const line = read(status);
  if (line === null) return null;
  // Where the check counted lines, the digit is the whole of the badge: it is `problems.length`,
  // the length of the very list the callout under the header draws. Where it counted nothing the
  // badge names the state instead, because a zero printed over a file nobody read would read as a
  // settled question.
  const count = line.problems.length;
  if (count !== 0) return <Badge tone="danger">{`${String(count)} ${count === 1 ? "problem" : "problems"}`}</Badge>;
  switch (line.team.state) {
    case "unchecked":
      return <Badge tone="warning">Not checked</Badge>;
    case "checkFailed":
      return <Badge tone="warning">Could not check</Badge>;
    case "none":
      return <Badge tone="neutral">No team file</Badge>;
    case "ambiguous":
      return <Badge tone="neutral">Choose a team file</Badge>;
    case "unlistable":
      return <Badge tone="danger">Could not read the folder</Badge>;
    case "unreadable":
      return <Badge tone="danger">Could not read the file</Badge>;
    case "invalid":
      return <Badge tone="danger">Not valid JSON</Badge>;
    case "refused":
      return <Badge tone="danger">Does not match the team format</Badge>;
    case "team": {
      // Nothing is counted, so no digit may be printed as if something were; and "Valid" is a
      // clean bill of health the answer has not earned while the rules' own entries are listed
      // under it. The callout below names those entries and numbers them, so the badge above the
      // list and the list are one quantity.
      const reported = reportedCount(line.team);
      if (reported !== 0) return <Badge tone="warning">{`${String(reported)} reported`}</Badge>;
      return <Badge tone="success">Valid</Badge>;
    }
  }
}
/**
 * The panel's own top: the team's name, the one badge the check earned, and the two things a
 * person can ask for from anywhere on the screen.
 *
 * The path is not here. It is the file's own address rather than anything about the team, and the
 * top of the panel is the most valuable space on it, so the path sits in File & setup instead.
 * Install is the only solid button on the screen, and it sits with its own confirm inside the
 * Install to bot card on the Team tab; every button here is an outline or an icon.
 */
function headerCard(): OrcaNode {
  const answer = read(detail);
  const team = answer === null || answer.state !== "team" ? null : answer;
  const changes = changesForDraft();
  return (
    <Box background="muted" padding="md" radius="md" gap="sm">
      <Row gap="sm" align="center" wrap>
        <Heading level={2}>{clip(team === null ? PANEL_TITLE : team.team)}</Heading>
        {statusBadge()}
      </Row>
      <Row gap="sm" align="center" wrap>
        {/* Discard puts every field back to what the file says, and takes the lines about presses
            down with them. It has nothing to do, and is disabled, while the draft holds no change
            and no press is being complained about. */}
        <Button
          {...SECONDARY_BUTTON}
          icon="close"
          disabled={(changes.length === 0 && !pressErrorStands()) || read(busy) || saving}
          onPress={() => discardDraft()}
        >
          Discard changes
        </Button>
        {/* One press does the two things that tell a person whether the screen is current: the
            worker re-runs its check against the file, and the panel re-reads everything it draws.
            It carries its word as well as its icon, so it reads as a button at a glance. */}
        <Button
          {...SECONDARY_BUTTON}
          icon="refresh"
          tooltip="Re-read the team file and re-check it"
          disabled={read(busy)}
          onPress={() => void reload()}
        >
          Reload
        </Button>
        <Button {...SECONDARY_BUTTON} onPress={startNewTeam}>New team</Button>
        {/* The file switching lives in File & setup; this is the shortcut to it, which is what
            keeps "open another file" reachable from the top of the panel in every state. */}
        <IconButton {...SECONDARY_BUTTON} icon="folder" label="File & setup" onPress={() => set(tab, TAB_FILE)} />
      </Row>
      {changes.length === 0 ? null : (
        <Stack gap="xs">
          <Text muted>What Install would write:</Text>
          {changes.map((each, index) => (
            <Text key={positionKey("header.change", index)}>{clip(`${each.label}: ${each.value}`)}</Text>
          ))}
        </Stack>
      )}
      {/* The one press that writes, drawn with the header so it stands above the form on every tab:
          finding the way to save the team was the complaint this button answers, and a person who
          edits a member on the Members tab must not have to hunt for the press that keeps the edit. */}
      <BotInstallCard />
    </Box>
  );
}

/** What the last confirmed install put on the team file, in the owner's words, until the next edit. */
function saveCallout(): OrcaNode {
  const result = read(saveResult);
  if (result === null) return null;
  const opened = read(document);
  const path = opened === null || opened.state !== "document" ? "" : opened.path;
  if (result === "saved") {
    const name = path === "" ? "" : path.slice(path.lastIndexOf("/") + 1);
    return <Callout tone="success" title={name === "" ? "Saved" : clipProp(`Saved to ${name}`)} icon="check" />;
  }
  return <Callout tone="neutral" title="No change: the file already said this" icon="info" />;
}



/** One validator entry as the line it is listed by: where it was raised, then the worker's words. */
function issueLine(issue: TeamStatusIssue): string {
  return `${issue.path}: ${issue.message}`;
}

/**
 * What the check has against the file, listed under the header in the worker's own words.
 *
 * `WorkerStatus.problems` is the single list: the badge's digit is its length and this callout draws
 * every line of it, so one screen cannot show four problems while the bar shows three. The lines that
 * stop an install stand under a heading of their own, because the worker's install refuses exactly
 * those, and the button above is disabled while any of them remains: the screen, the gate and the
 * press answer to one list. What this computer turned down keeps a sentence of its own instead, since
 * it is counted by nobody and stops no press. Entries this host could not answer for are not this
 * callout's to say: each is listed once, with the reason the worker gave, on File & setup, and the
 * header's badge does not number them either. A file with nothing counted, nothing blocking and
 * nothing reported gets no callout at all: the badge says it.
 */
function problemsCallout(): OrcaNode {
  const answer = read(detail);
  if (answer === null || answer.state !== "team") return null;
  const lines = read(status)?.problems ?? [];
  const counted = new Set(lines);
  const blockers = installBlockers(answer.issues);
  const blocked = new Set(blockers.map(issueLine));
  const reported = reportedIssues(answer.issues).filter((issue) => {
    const line = issueLine(issue);
    return !counted.has(line) && !blocked.has(line);
  });
  if (lines.length === 0 && blockers.length === 0 && reported.length === 0) return null;
  const layerOf = new Map(lines.map((line) => [line, answer.issues.find((issue) => issueLine(issue) === line)?.layer]));
  const listed = lines.length + blockers.length + reported.length;
  const body = calloutLines(lines, layerOf, blockers, reported);
  return (
    <Callout
      tone={lines.length === 0 ? "warning" : "danger"}
      title={
        lines.length !== 0
          ? `${String(lines.length)} counted, the same lines the bar numbers`
          : `${String(listed)} ${listed === 1 ? "entry" : "entries"} the check raised, none of them counted`
      }
      icon={lines.length === 0 ? "warning" : "error"}
    >
      {/* More than three lines go into a Collapsible, open at first: the panel starts as
          informative as it was, and the owner can put the list away without losing the count the
          title already states. */}
      {listed > 3 ? <Collapsible title={`${String(listed)} lines`} defaultOpen>{body}</Collapsible> : body}
    </Callout>
  );
}

/** The three lists the callout holds, in the order a person acts on them: what will not load, what
 *  stops the install, and what this computer turned down. */
function calloutLines(
  lines: readonly string[],
  layerOf: Map<string, TeamStatusIssue["layer"] | undefined>,
  blockers: readonly TeamStatusIssue[],
  reported: readonly TeamStatusIssue[],
): OrcaNode {
  return (
    <Stack gap="xs">
      <CountedLines lines={lines} layers={layerOf} />
      {fixLines(blockers)}
      {reportedLines(reported)}
    </Stack>
  );
}

/**
 * The lines an install refuses, each named by the field a person goes and fills in. The heading is
 * the whole instruction: with these filled, the press above comes back, because the worker's install
 * asks the very same entries the panel is listing here.
 */
function fixLines(blockers: readonly TeamStatusIssue[]): OrcaNode {
  if (blockers.length === 0) return null;
  const onScreen = draftDocument();
  return (
    <Stack gap="xs">
      <Text>Fix before installing</Text>
      {blockers.map((issue, index) => (
        <Row key={positionKey("fix", index)} gap="sm" align="start" wrap>
          <Text>{clip(`${onScreen === null ? issue.path : fieldWords(onScreen, issue.path)}: ${issue.message}`)}</Text>
        </Row>
      ))}
    </Stack>
  );
}

/** The entries this computer's own rules turned down, under the sentence that says what they are. */
function reportedLines(reported: readonly TeamStatusIssue[]): OrcaNode {
  if (reported.length === 0) return null;
  return (
    <Stack gap="xs">
      <Text muted>Not offered by this computer, and none of them stops an install.</Text>
      {reported.map((issue, index) => (
        <Row key={positionKey("reported", index)} gap="sm" align="start" wrap>
          <Text muted>{issue.layer}</Text>
          <Text>{clip(issueLine(issue))}</Text>
        </Row>
      ))}
    </Stack>
  );
}

/**
 * The held, unverified entries, as one line where the owner reads the file's own setup: how many
 * settings this host could not check. The causes sit closed under it, each said once with the
 * number of settings it holds, because one missing command holds every setting that names it.
 */
function heldEntries(held: readonly TeamStatusIssue[]): OrcaNode {
  if (held.length === 0) return <Text muted>Every setting was checked on this computer.</Text>;
  const causes = heldCauses(held);
  return (
    <Collapsible
      title={`Couldn't check ${String(held.length)} ${held.length === 1 ? "setting" : "settings"} on this computer`}
      description={`${UNVERIFIED_WORD}, counted as no problem`}
    >
      <Stack gap="xs">
        {causes.map((each, index) => (
          <Text key={positionKey("held", index)}>{clip(`${each.cause} (${String(each.count)})`)}</Text>
        ))}
      </Stack>
    </Collapsible>
  );
}

/** The distinct causes of held entries, in first-seen order, each with how many entries it holds. */
export function heldCauses(held: readonly TeamStatusIssue[]): { cause: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const issue of held) {
    const cause = issue.message.replace(/^could not check on this host: /, "");
    counts.set(cause, (counts.get(cause) ?? 0) + 1);
  }
  return [...counts].map(([cause, count]) => ({ cause, count }));
}

/**
 * The lead bot the screen holds, read from the draft rather than from the file, so a bot chosen in
 * the picker counts before any save: the install is asked about the bytes on screen, and the bot it
 * names is the bot those bytes name. Blank is no bot, which is where a team made from a shipped
 * preset starts.
 */
function chosenBot(): string {
  const held = read(draft);
  if (held === null) return "";
  const lead = held.doc["lead"];
  if (lead === null || typeof lead !== "object" || Array.isArray(lead)) return "";
  const bot = (lead as Record<string, unknown>)["bot"];
  return typeof bot === "string" ? bot.trim() : "";
}

/**
 * Whether the screen is holding a complaint about one press: a save the worker refused, a request
 * nobody answered, or an install answer that says the install did not happen. Discard is the press
 * that puts the screen back, so it has to be reachable while one of these stands, edit or no edit.
 * A standing confirm is not a complaint; it has its own Cancel beside it.
 */
function pressErrorStands(): boolean {
  if (read(notice).length > 0) return true;
  const answer = read(botInstall);
  return answer !== null && answer.state !== "installed" && answer.state !== "confirm";
}

/** The held draft's changes, or none when no draft belongs to the document on screen. */
function changesForDraft(): Change[] {
  const opened = read(document);
  const held = read(draft);
  if (held === null || opened === null || opened.state !== "document") return [];
  if (held.against !== `${opened.path}|${opened.hash}`) return [];
  return changesFor(held.file, held.doc, held.origin);
}

/** Re-checking runs the check against the file on screen, so the bar the check repaints and this
 *  screen describe the same file. */
async function recheck(): Promise<void> {
  const aimed = read(target);
  await ask(RECHECK_REQUEST, () => plugin.request(RECHECK_REQUEST, aimed === undefined ? undefined : { target: aimed }, options()), (next) => set(status, next));
}


/**
 * The header's one re-read. The check goes first, because it is the check that decides what the
 * lines under the header say, and the screen then asks everything again against the same aim.
 * `load` clears the lines that name a request it is about to ask again, and the check is not one of
 * them: a check that failed keeps its line rather than vanishing behind a screen that looks answered.
 */
async function reload(): Promise<void> {
  const before = read(notice);
  await recheck();
  const fromCheck = read(notice).filter((each) => !before.includes(each));
  await load();
  for (const line of fromCheck) {
    update(notice, (lines) => (lines.some((each) => each.line === line.line) ? lines : [...lines, line]));
  }
}
function notices(): OrcaNode {
  const lines = read(notice);
  if (lines.length === 0 && read(droppedEdits).length === 0) return null;
  // Three titles, because three different things happened. Lines in the first callout are
  // requests nobody answered; lines in the second are the worker answering and declining,
  // which is an answer and must not read as a breakdown (`tests/panel.test.ts` drives
  // both); lines in the third are the panel's own account of edits it dropped, which is
  // neither a breakdown nor a refusal, and says nothing about the file.
  const stalled = lines.filter((each) => each.kind === "unanswered");
  const declined = lines.filter((each) => each.kind === "refused");
  const dropped = read(droppedEdits);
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
      {dropped.length === 0 ? null : (
        <Callout tone="warning" title="Your edits were dropped" icon="warning">
          <Stack gap="xs">
            {dropped.map((each, index) => (
              <Text key={positionKey("dropped", index)}>{each.line}</Text>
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

/**
 * The card's sentence for the reason the worker gave for not listing the path a person aimed at.
 *
 * The worker owns the reason and this screen owns the sentence: a panel that guessed why would be
 * stating a fact about the owner's disk that nothing had checked, which is the failure these cards
 * were rebuilt to stop. Each branch is one thing that was measured, and no branch borrows the
 * search's sentence about finding nothing. With no reason given the card says the worker did not
 * say, rather than choosing a cause.
 */
function aimedSentence(aimed: { path: string; listed: boolean; reason?: AimedPathRefusal }): string {
  // The union is the worker's and the check is this screen's: a reason that is not one of the
  // measured values - from a worker this panel was not built beside, or a field that arrived from
  // somewhere else - is refused here rather than drawn, and the card falls back to saying the
  // worker did not say.
  const said = aimed.reason;
  const reason = said !== undefined && isAimedPathRefusal(said) ? said : undefined;
  switch (reason) {
    case "a directory":
      return `${aimed.path} is a directory. A team file is a file whose name ends in ${TEAM_FILE_SUFFIX}, so it was not read and nothing here is listed.`;
    case "not readable":
      return `${aimed.path} is there and could not be read. Nothing was opened, so the worker cannot say what it holds.`;
    case "no file at this path":
      return `Nothing is at ${aimed.path}. Check the name in the Team file box and press Open.`;
    case "not a file":
      return `${aimed.path} could not be read, because it is not a file.`;
    case "not a team file name":
      return `${aimed.path} does not end in ${TEAM_FILE_SUFFIX}, so it is not listed as a team file. What it holds is read and shown below.`;
    default:
      // Two different facts, and the card says which one it is holding: nothing was measured, or
      // what was measured is not a reason this screen knows how to say. Neither is answered with a
      // cause chosen here.
      return said === undefined
        ? `${aimed.path} is not listed as a team file, and the worker did not say why.`
        : `${aimed.path} is not listed as a team file, and the reason the worker gave is not one this screen knows.`;
  }
}

/**
 * The file the screen is reading, from whichever answer carries it: the opened document first,
 * and the path the worker named when no document came with it. A file nobody could read still has
 * an address, and the person who has to go and fix it needs to know which file is meant.
 */
function openPath(): string | null {
  const opened = read(document);
  if (opened !== null && opened.state === "document") return opened.path;
  const answer = read(detail);
  if (answer === null) return null;
  return "path" in answer ? answer.path : null;
}

/**
 * The file the screen is reading, and the two ways to point it at another one.
 *
 * The box is the one way this surface can be aimed: Orca gives a panel a focused workspace's id,
 * branch and display name and no path of its own, there is no document to read a file from, and
 * there is no picker to choose one with, so a path has to be something a person types. Pressing
 * Open and pressing Enter in the box settle on the same text; that text is what the requests
 * carry, and the worker is never told it exists. Choosing a file from the picker below is a press
 * for the same reason: a name the person cannot press leaves the path they want on the screen and
 * unopenable.
 */
function teamFileCard(): OrcaNode {
  const known = read(listing);
  return (
    <Card
      title="Team file"
      description={clipProp("the file the fields are filled from; Open and Enter in the box both settle on the text they hold")}
    >
      <Stack gap="sm">
        {/* The one box holds both the file the screen is reading and what a person types into it
            next. The card draws no second line about the path: this box says which file it is, Enter
            in it opens what it holds, and `Open` beside it is the same press. */}
        <Row gap="sm" align="end" wrap>
          <Box grow>
            <Input
              label="Team file"
              placeholder="a team name, or an absolute path to a .team.json file"
              value={read(targetDraft)}
              disabled={read(busy)}
              maxLength={MAX_PROP}
              onChange={(value) => set(targetDraft, value)}
              onSubmit={() => openTyped()}
            />
          </Box>
          <Button {...SECONDARY_BUTTON} icon="search" disabled={read(busy)} onPress={() => openTyped()}>
            Open
          </Button>
        </Row>
        {teamFiles(known)}
      </Stack>
    </Card>
  );
}

/**
 * What the picker holds: the team files the worker listed, then the files opened most recently that
 * the listing does not already hold. A path the worker refused to list is in neither, because the
 * worker said it is not a team file it can open.
 */
function openFileChoices(known: TeamList): { found: string[]; opened: string[] } {
  const aimed = known.aimed;
  const refusedPath = aimed !== undefined && !aimed.listed ? aimed.path : null;
  const found = known.files.filter((file) => file !== refusedPath);
  const listed = new Set(found);
  return {
    found,
    opened: read(recentTeamFiles).filter((file) => !listed.has(file) && file !== refusedPath),
  };
}

/**
 * The one line saying where the picker's choices came from. "The plugin's own resolution" is true of
 * a search and false of a path a person typed, and using it for the second case would dress their
 * own file in the plugin's authority. The files opened most recently are the panel's own record, so
 * they are said as the panel's own, and only when they add a choice the listing does not hold.
 */
function choicesLine(known: TeamList): string {
  const fromListing =
    known.origin === "panel" ? "the path you typed in the Team file box" : (known.dir ?? "the plugin's own resolution");
  const { opened } = openFileChoices(known);
  if (opened.length === 0) return fromListing;
  return `${fromListing}, and the ${String(opened.length)} team ${opened.length === 1 ? "file" : "files"} opened most recently`;
}

/**
 * The picker's words for one file: its own name, or its whole path when another choice carries the
 * same name. Two folders can each hold a `team.team.json`, and a picker that called both "team"
 * would leave a person choosing by guesswork.
 */
function fileLabel(path: string, all: readonly string[]): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return all.some((other) => other !== path && other.slice(other.lastIndexOf("/") + 1) === name) ? path : name;
}

/**
 * The one control that chooses a file to read. It shows the file the screen holds rather than the
 * last thing pressed, so what the picker says matches the fields above it.
 */
function filePicker(known: TeamList): OrcaNode {
  const { found, opened } = openFileChoices(known);
  // A picker's whole list of choices travels to the host as one prop, and the host drops any prop
  // over 1,024 characters - taking every other choice down with it. A path too long to be carried
  // is therefore left out of the picker rather than offered, and said of, so a listing that holds
  // one does not lose the files a person can still choose.
  const paths = [...found, ...opened].filter((path) => path.length <= MAX_PROP);
  if (paths.length === 0) {
    return found.length + opened.length === 0 ? null : (
      <Text muted>{clip("A team file here has a path too long for this screen to offer; type its path into the Team file box and press Open.")}</Text>
    );
  }
  const open = openPath();
  return (
    <Select
      label="Open a team file"
      placeholder="choose a team file"
      value={open !== null && paths.includes(open) ? open : undefined}
      options={paths.map((path) => ({ value: path, label: clipProp(fileLabel(path, paths)) }))}
      disabled={read(busy)}
      onChange={(value) => openTeamFile(value)}
    />
  );
}

/** The team files the worker resolved and listed, read by the one resolution rule every surface
 *  uses (D15), beside the reason it did not list the path a person aimed at. */
function teamFiles(known: TeamList | null): OrcaNode {
  if (known === null) return <Text muted>Asking the worker which team files it knows of.</Text>;
  if (known.unreadableDir !== undefined) {
    // A directory the search could not open has no listing, and "no team file was found" would
    // be a claim about it that nobody is in a position to make.
    return <Text muted>{`The worker could not read ${known.unreadableDir}, so it cannot say what team files it holds.`}</Text>;
  }
  const aimed = known.aimed;
  const refused = aimed !== undefined && !aimed.listed;
  if (refused && known.files.length === 0) {
    // The path a person typed was not a team file the worker could list, and the reason is the
    // worker's, never this screen's. The listing is withheld with it: what the directory above a
    // path holds is not an answer about that path, and drawing those files here reads as though
    // the aimed path itself had been read. The search's sentence about finding nothing belongs to
    // a search, and no search ran.
    return (
      <Stack gap="xs">
        <Text muted>{clip(aimedSentence(aimed))}</Text>
        {/* The listing is withheld, and the files this panel opened before are its own record, not a
            claim about this directory, so the picker stays open to them. */}
        {filePicker(known)}
      </Stack>
    );
  }
  return (
    <Stack gap="xs">
      {/* One line says where the choices came from, because the worker's search and a path somebody
          typed are two different facts. */}
      <Text muted>{clipProp(choicesLine(known))}</Text>
      {/* A readable file under the wrong name is still a file in this directory, so its reason
          is said above the directory's own team files rather than instead of them. */}
      {refused ? <Text muted>{clip(aimedSentence(aimed))}</Text> : null}
      {known.files.length === 0 ? (
        // The one screen allowed to say there is no team file, and it says where it looked.
        // Naming the directory is the difference between advice and a dead end: an environment
        // variable and a command flag are both levers this surface cannot pull, so the two
        // things a person standing here can actually do are name a path above, or put a file
        // in the one directory named below.
        <Text muted>
          {known.searchedFrom === undefined
            ? `No team file was found. Type the path of a ${TEAM_FILE_SUFFIX} file into the Team file box and press Open.`
            : `No team file was found at or above ${known.searchedFrom}. Type the path of a ${TEAM_FILE_SUFFIX} file into the Team file box and press Open, or keep one there.`}
        </Text>
      ) : null}
      {filePicker(known)}
    </Stack>
  );
}

/**
 * Aim the screen at the text the box holds, exactly as a press of Open does: typed text becomes
 * the aim, and clearing the box and pressing is how a person gets the plugin's own search back.
 * The path a press settles on is the one the next panel opens on, and an empty box is what forgets
 * it. Enter in the box is the same press, so a person who has typed a path need never find the
 * button beside it.
 */
function openTyped(): void {
  const typed = read(targetDraft).trim();
  set(target, typed === "" ? undefined : { path: typed });
  set(openedTeamFile, typed);
  void load();
}

/**
 * The body: one renderer per state the answer can be in, and the answer's tag is the only thing
 * that chooses between them.
 *
 * This replaced a function that inferred the state from which optional fields were present, and
 * that inference is where every false claim in this panel's history came from - two team files in
 * one directory and no team file at all both arrived as an empty object, and the screen drew the
 * second over the first. Each variant below carries what that state established, so a renderer
 * cannot reach for a path, a name or a count its answer never had.
 */
/**
 * The body: the tabs the team is read through, and above them the one message the answer's state
 * owns when it is not a team at all.
 *
 * The answer's tag is the only thing that chooses between these. This replaced a function that
 * inferred the state from which optional fields were present, and that inference is where every
 * false claim in this panel's history came from - two team files in one directory and no team file
 * at all both arrived as an empty object, and the screen drew the second over the first. Each
 * renderer carries what its state established, so none can reach for a path, a name or a count its
 * answer never had.
 *
 * File & setup is drawn whatever the state is, and is the tab a broken file opens on: a person
 * standing at a file that cannot be read still has to be able to name another one. The Members tab
 * is shut beside such a file because there is no roster to pick a member out of; the Team tab stays
 * open because the section that starts a team lives there, and a file nobody can use is exactly
 * when a person wants to start another one.
 */
function bodySlot(): OrcaNode {
  const answer = read(detail);
  if (answer === null) return read(asked) ? <NoAnswer /> : <Asking />;
  const team = answer.state === "team" ? answer : null;
  return (
    <Stack gap="md">
      {team === null ? stateMessage(answer) : missingDocument()}
      <Tabs label="Team" value={read(tab)} onChange={(next) => set(tab, next)}>
        <Tab value={TAB_TEAM} label="Team">
          <TeamTab />
        </Tab>
        <Tab value={TAB_MEMBERS} label={`Members (${String(memberCount(answer))})`} disabled={team === null}>
          {team === null ? null : <MembersTab />}
        </Tab>
        <Tab value={TAB_FILE} label="File & setup">
          <FileSetupTab answer={answer} />
        </Tab>
      </Tabs>
    </Stack>
  );
}

/**
 * What a state that is not a team says about itself, in place of the two field tabs. The counted
 * lines come from the worker, and a refusal says what it did to the file in the worker's own words;
 * no branch here chooses a cause the answer did not hand over.
 */
function stateMessage(answer: TeamAnswer): OrcaNode {
  switch (answer.state) {
    case "unchecked":
      return <NotCheckedYet />;
    case "none":
      return <NoTeamFile />;
    case "unlistable":
      return (
        <Callout tone="danger" title="The search could not read a directory" icon="error">
          <Stack gap="xs">
            <CountedLines lines={countedLines()} />
            <Text muted>The worker cannot say what that directory holds, so it cannot say the search found nothing.</Text>
          </Stack>
        </Callout>
      );
    case "unreadable":
      return (
        <Callout tone="danger" title="The team file could not be read" icon="error">
          <Stack gap="xs">
            <Text muted>{clip(answer.path)}</Text>
            <CountedLines lines={countedLines()} />
            <LeftAsItIs />
          </Stack>
        </Callout>
      );
    case "invalid":
      return (
        <Callout tone="danger" title="The team file is not valid JSON" icon="error">
          <Stack gap="xs">
            <Text muted>{clip(answer.path)}</Text>
            <CountedLines lines={countedLines()} />
            <LeftAsItIs />
          </Stack>
        </Callout>
      );
    case "refused":
      return (
        <Callout tone="danger" title="This file doesn't match the team format" icon="error">
          <Stack gap="xs">
            <Text muted>{clip(answer.path)}</Text>
            <CountedLines lines={countedLines()} />
            <Text muted>Nothing from this file is drawn, because nothing in it has been read as a team.</Text>
            <LeftAsItIs />
          </Stack>
        </Callout>
      );
    case "ambiguous":
      return <MoreThanOneTeamFile dir={answer.dir} names={answer.names} />;
    case "checkFailed":
      return (
        <Callout tone="warning" title="The check did not finish" icon="warning">
          <Text>{clip(answer.failure)}</Text>
        </Callout>
      );
    case "team":
      return null;
  }
}

/** How many members the Members tab holds: the draft's own list when there is one, because that is
 *  what the tab draws, and the roster the worker answered with until then. */
function memberCount(answer: TeamAnswer): number {
  const held = read(draft);
  if (held !== null) {
    const members = held.doc["members"];
    if (Array.isArray(members)) return members.length;
  }
  return answer.state === "team" ? answer.members.length : 0;
}

/** The draft's own document, or nothing when no draft belongs to the document on screen. Both field
 *  tabs draw out of this object and edit it, so a key no control shows stays in it as the file holds
 *  it, and a field of one member is the only place its value is ever read from. */
function draftDocument(): Record<string, unknown> | null {
  const opened = read(document);
  const held = read(draft);
  if (held === null || opened === null || opened.state !== "document") return null;
  if (held.against !== `${opened.path}|${opened.hash}`) return null;
  return held.doc;
}

/** The member the Members tab edits: the one the picker holds, kept inside the list the draft
 *  actually holds, and the first member when nobody has touched the picker. Clamped where it is read
 *  rather than stored clamped, so a press of Add member can put the selection on the new member and a
 *  press of Remove can pull it back inside the shortened list without two rules for what a valid
 *  choice is. */
function chosenMember(count: number): number {
  if (count === 0) return 0;
  return Math.min(Math.max(read(member), 0), count - 1);
}

/** The tab that reads the team: the section that starts one at the top, then the team's own two
 *  groups - its name and description, then the bot and agent the lead runs as and its role prompt.
 *
 *  Each group is a bordered box under a heading of its own, and the heading is what says whose fields
 *  the ones below it are: "Name" under "Lead" is the lead's name. The team's description is read and
 *  mended in its own box, which is the one place the screen shows it. */
function TeamTab(): OrcaNode {
  const doc = draftDocument();
  return (
    <Stack gap="md">
      {doc === null ? null : <FieldGroup block={teamBlock(doc)} doc={doc} />}
      {doc === null ? null : <FieldGroup block={leadBlock(doc)} doc={doc} />}
      {doc === null ? null : <TeamFallbacks doc={doc} />}
    </Stack>
  );
}

/**
 * The team-level fallbacks: each one a run that the members ticked in it fall back to, and the
 * sentence that tells the lead when. A member's own Fallback section is for one member; these are
 * for a run several members share.
 */
function TeamFallbacks({ doc }: { doc: Record<string, unknown> }): OrcaNode {
  const entries = fallbackEntries(doc);
  return (
    <Box border radius="md" padding="md">
      <Stack gap="sm">
        <Row gap="sm" align="center" wrap>
          <Heading level={3}>Team fallbacks</Heading>
          <Button {...SECONDARY_BUTTON} icon="add" disabled={read(busy)} onPress={() => addFallback()}>
            Add fallback
          </Button>
        </Row>
        <Text muted>Another agent, model and effort that the ticked members run on, and when the lead should switch to it.</Text>
        {entries.map((entry, index) => (
          <Stack key={positionKey("team.fallback", index)} gap="sm">
            <Row gap="sm" align="center" wrap>
              <Text>{clip(entry.heading)}</Text>
              <Button {...REMOVE_BUTTON} icon="delete" disabled={read(busy)} onPress={() => removeFallback(index)}>
                Remove
              </Button>
            </Row>
            <Text muted>For these members:</Text>
            <Row gap="sm" wrap>
              {fallbackCovers(doc, index).map((cover, at) => (
                <Checkbox
                  key={positionKey(`team.fallback.${String(index)}.for`, at)}
                  label={clipProp(cover.unknown === true ? `${cover.name} (no such member)` : cover.name)}
                  checked={cover.covered}
                  disabled={read(busy)}
                  onChange={(next: boolean) => coverFallback(index, cover.name, next)}
                />
              ))}
            </Row>
            {blockLines(entry.block, doc)}
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}

/**
 * The roster, and below it the one member the roster has picked out. The picker is how a person says
 * which member they mean, and it carries that member's position rather than its name: while a name
 * is being edited two members can hold the same words, and two options reading alike must still mean
 * two members. The editor holds the picked member alone, so the page is as long as one member
 * whatever the team's size, and the values a person typed into one member belong to that member.
 */
function MembersTab(): OrcaNode {
  const doc = draftDocument();
  if (doc === null) return null;
  const entries = memberEntries(doc);
  const at = chosenMember(entries.length);
  const chosen = entries[at];
  return (
    <Stack gap="md">
      <Row gap="sm" align="end" wrap>
        {/* Three presses reach every member: the picker picks one, Add member puts a new one on the
            end, and Remove takes the picked one out. They stand on one row because they are the three
            things a person does with the roster, and the editor follows them directly. Nothing is
            written until Install to bot is confirmed. */}
        <Select
          label="Member"
          placeholder="no member to pick yet"
          value={entries.length === 0 ? undefined : String(at)}
          options={entries.map((entry, index) => ({
            value: String(index),
            label: clipProp(entry.enabled ? entry.heading : `${entry.heading} (off)`),
          }))}
          disabled={read(busy) || entries.length === 0}
          onChange={(value) => pickMember(value)}
        />
        <Button {...SECONDARY_BUTTON} icon="add" disabled={read(busy)} onPress={() => addMember()}>
          Add member
        </Button>
        <Button
          {...REMOVE_BUTTON}
          icon="delete"
          disabled={read(busy) || entries.length <= 1}
          onPress={() => removeMember(at)}
        >
          Remove
        </Button>
      </Row>
      {entries.length === 0 ? (
        <Text muted>This file holds no member yet, so there is nothing to pick out. Add member puts the first one in.</Text>
      ) : null}
      {chosen === undefined ? null : <FieldGroup block={chosen.block} doc={doc} />}
    </Stack>
  );
}

/**
 * Stand the editor on the member the picker names. The choice carries the member's position, so two
 * members holding the same words in their name cannot be confused for each other, and an edit a
 * person typed stays with the member it was typed for.
 */
function pickMember(value: string): void {
  const at = Number(value);
  if (Number.isInteger(at) && at >= 0) set(member, at);
}

/** The file, the command that binds the lead, and the entries this host could not answer for. */
function FileSetupTab({ answer }: { answer: TeamAnswer }): OrcaNode {
  const team = answer.state === "team" ? answer : null;
  return (
    <Stack gap="md">
      {teamFileCard()}
      {/* The command and the unverified entries both belong to a file the worker read as a team.
          A file nobody read has no lead to bind and no slot a host could have answered for, and
          its own callout above the tabs already carries the reason the worker gave. */}
      {team === null ? null : <BindCommandCard />}
      {team === null ? null : heldEntries(team.issues.filter((issue) => entryGroup(issue.layer) === "held"))}
    </Stack>
  );
}

/**
 * One bordered group of the form: what stands over it, and the controls the block names under it -
 * the switches together on the top row, the one-line boxes a row at a time in grids that fold
 * away in a narrow panel, and the sentences one to a row in the order the file is read.
 *
 * The draft is the document the worker handed over, parsed, and every control reads and edits it,
 * so a key no control shows stays in it as the file holds it. A field whose value is longer than a
 * control may carry is shown cut short and disabled, because a save of half a value would write a
 * file nobody wrote.
 *
 * A member's block carries no heading. The picker named the member, and the Name box at the top of
 * the block holds those words as the value they can edit, so a heading over it would print the
 * member's name a third time on one screen without saying anything new. What
 * stands at the top of a member's block instead are its three switches: whether it is on, whether
 * its run is pinned to its chosen model, and whether it may write files.
 */
function FieldGroup({ block, doc }: { block: FieldBlock; doc: Record<string, unknown> }): OrcaNode {
  return (
    <Box border radius="md" padding="md">
      <Stack gap="sm">{blockLines(block, doc)}</Stack>
    </Box>
  );
}

/**
 * The lines one block draws, in order: the row that opens it, the one-line boxes a row at a time,
 * the sentences, and the closed sections below them.
 *
 * A section holds the fields of one object the entry nests, and its own block draws them by these
 * same rules, so a grid inside a section folds in a narrow panel exactly as one above it does.
 * Only the bordered box is the parent's: a section inside a section is a handle and its fields,
 * not a second frame around them.
 */
function blockLines(block: FieldBlock, doc: Record<string, unknown>): OrcaNode[] {
  const switches = block.switches.map((field) => fieldControl(field, doc));
  // The row that opens the block: the words saying whose fields follow, with the switches beside
  // them. A member's block carries no such words - the picker above named the member - and then
  // the row holds the switches alone.
  const heading = block.heading === null ? null : <Heading level={3}>{clip(block.heading)}</Heading>;
  const opening =
    block.heading === null && switches.length === 0 ? null : (
      <Row gap="sm" align="center" wrap>
        {heading}
        {switches}
      </Row>
    );
  return [
    opening,
    // One Grid per row of the table, so the pair in a row sits beside its partner and a row
    // holding one control gives that control the whole width of the box.
    ...block.rows.map((row, index) =>
      row.length === 0 ? null : (
        <Grid key={positionKey("row", index)} minItemWidth="sm">
          {row.map((field) => fieldControl(field, doc))}
        </Grid>
      ),
    ),
    ...block.sentences.map((field) => fieldControl(field, doc)),
    ...block.sections.map((section) => <ClosedSection key={positionKey(`section.${section.path}`, 0)} section={section} doc={doc} />),
  ];
}

/**
 * One nested object as a section of its own, closed at first.
 *
 * Closed is what keeps the four boxes about another run off a screen a person came to for the
 * member's own, and Orca keeps a closed section's contents out of the tree entirely, so the
 * controls exist only once somebody has opened it. Which sections are open belongs to this panel -
 * it is a fact about the screen being read, not about the file, and nothing about the draft moves
 * when a handle is pressed.
 */
function ClosedSection({ section, doc }: { section: FieldSection; doc: Record<string, unknown> }): OrcaNode {
  const open = read(openSections).includes(section.path);
  const onToggle = (next: boolean): void => {
    update(openSections, (paths) =>
      next ? (paths.includes(section.path) ? paths : [...paths, section.path]) : paths.filter((each) => each !== section.path),
    );
  };
  return (
    <Collapsible title={clipProp(section.title)} description={clipProp(section.description ?? "")} open={open} onChange={onToggle}>
      {open ? <Stack gap="sm">{blockLines(section.block, doc)}</Stack> : null}
    </Collapsible>
  );
}

/**
 * One control for one field, reading the draft and editing a copy of it, with the sentence saying
 * what the field is for drawn under it when the field carries one. The words belong to the field
 * rather than to this screen, so the lead's role prompt and a member's each say what theirs does.
 */
function fieldControl(field: TeamField, doc: Record<string, unknown>): OrcaNode {
  const value = field.read(doc);
  const tooLong = typeof value === "string" && value.length > MAX_PROP;
  // A field the host can answer for is a picker while the gather's answer is in hand. A
  // value too long for a control stays the box the too-long rule already draws: the picker
  // could not carry it, and no half of it may become what a save writes back.
  if (field.choice !== undefined && !tooLong) {
    // The object a nested field edits is the file's to hold or not to hold. With none yet the
    // picker still offers what the same field offers on a member that has one, and the first value
    // chosen or typed is what puts the object in the file.
    const holder = holderFor(doc, field.path) ?? {};
    const spec = choiceSpec(field, holder, typeof value === "string" ? value : "");
    if (spec !== null) return choiceControl(field, doc, spec);
  }
  const props = {
    label: clipProp(field.label),
    disabled: tooLong || read(busy),
    onChange: (next: string | boolean) => void editDraft((target) => (applyEdit(target, field, next), true)),
  };
  // A value the panel cut short is shown as the file's own: its control is disabled and
  // never answers back, so the cut is never an edit.
  const shown = tooLong ? clipProp(value) : value;
  // A box a person types into stops them at `MAX_PROP`, the very length the panel stops
  // drawing at, so nobody is left holding an edit the screen cannot show them whole. The
  // value an edit holds therefore never exceeds what a control may carry as a prop.
  const typedProps = { ...props, maxLength: MAX_PROP };
  const control =
    field.kind === "switch" ? (
      <Switch {...props} checked={shown === true} />
    ) : field.kind === "multiline" ? (
      <Textarea {...typedProps} rows={field.rows ?? 3} value={String(shown)} />
    ) : (
      <Input {...typedProps} value={String(shown)} />
    );
  return (
    <Stack key={positionKey(`editor.${field.path}`, 0)} gap="xs">
      {control}
      {field.choice === undefined ? null : gatherNote(field)}
      {field.description === undefined ? null : <Text muted>{field.description}</Text>}
    </Stack>
  );
}

/** The option value that stands for "the file names nothing; the agent decides". */
const CHOICE_DEFAULT = "\u0000agent-default";
/** The option value that reveals the typed box below the picker. */
const CHOICE_OTHER = "\u0000other";
/** The option value that takes a nested object out whole, offered by its agent picker. */
const CHOICE_NONE = "\u0000none";

/** The option value that puts a member's own agent back to blank, which is where Orca's
 * default agent runs the member. Its label is what the person reads: "Orca default". */
const CHOICE_ORCA_DEFAULT = "\u0000orca-default";

/** The models `claude` runs on. It lists none of its own, so these are written down here. */
const CLAUDE_MODELS: readonly string[] = ["opus", "sonnet", "haiku"];
/** The effort levels offered when nothing this computer asked said what the agent takes. */
const UNKNOWN_EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];

/** One choice a picker offers: the value a save writes, and the words the choice reads as. */
type ChoiceOption = { value: string; label: string };

/** What one host-list picker holds: the choices the host gave, and the ones the picker adds. */
type ChoiceSpec = {
  /** The picker's choices, in the order it lists them, each with the words it reads as. */
  options: readonly ChoiceOption[];
  /** Whether "Agent default" is offered; choosing it takes the key out of the file. */
  allowDefault: boolean;
  /** Whether "Other…" is offered; choosing it reveals a box to type a value in. */
  allowOther: boolean;
  /** The worker's reason a list this field wants could not be read, drawn under the control. */
  note?: string;
};

/**
 * The host's own values, each reading as itself, with the file's value beside them when none of
 * the host's choices carries it. A value the file holds has to stay choosable, because the draft
 * is the file's parse and a picker that could not name a value would drop it on the next save.
 */
function optionsFor(list: readonly string[], value: string): ChoiceOption[] {
  return [
    ...list.map((each) => ({ value: each, label: each })),
    ...(value !== "" && !list.includes(value) ? [{ value, label: value }] : []),
  ];
}

/**
 * Whether the field is one member's own agent, the only agent choice a blank can carry. A
 * member the file gives no agent still runs, on the agent Orca gives the bot, so the picker
 * names that blank "Orca default". A fallback names a run the schema needs an agent for, so
 * its picker ends the fallback with "None" instead of offering the blank. The member's own
 * agent sits directly in the member object, such as `members.0.agent`; a fallback's agent
 * sits one level deeper, in an object of its own or in a team-level entry.
 */
function isMemberAgent(field: TeamField): boolean {
  const parts = field.path.split(".");
  return (
    field.choice === "agent"
    && field.group === undefined
    && parts.length === 3
    && parts[0] === "members"
    && parts[2] === "agent"
  );
}

/**
 * What this screen says for a bot Orca's live listing does not hold. A team file keeps the id of
 * whatever bot it was bound to, so the screen has to be able to talk about a bot it cannot name,
 * and the id it holds is not a word the owner reads.
 */
const NO_SUCH_BOT = "a bot Orca does not list";

/**
 * The screen's words for one bot: the name its owner gave it, which is the only bot word a
 * person reads. The id is what a team file holds in `lead.bot` and what every bot command names
 * a bot by, so it travels in the file and in the request. A listing that carried no name leaves
 * this screen that fact rather than the id.
 */
function botNameWords(name: string): string {
  const named = name.trim();
  return named === "" ? "a bot with no name in Orca" : named;
}

/**
 * The owner's bots as picker choices: each reads as the bot's name alone and writes the bot's id,
 * because the id is what the file holds and what every bot command names the bot by. Orca refuses
 * a second bot whose name is already in use, so two live bots never need telling apart on screen,
 * and only the bots `orca-ide bot list` answers with are offered at all: a bot folder left behind
 * by a bot Orca no longer lists is not a choice a person can make. The file's own value stays on
 * the list even when no bot carries it - an id a bot lost, or one a person typed - marked as a bot
 * Orca does not list, so a person can open a file whose lead names a bot Orca does not have,
 * change another field, and save it unchanged.
 */
function botOptions(bots: readonly BotChoice[], value: string): ChoiceOption[] {
  const options = bots.map((bot) => ({ value: bot.id, label: botNameWords(bot.name) }));
  if (value !== "" && !options.some((option) => option.value === value)) {
    options.push({ value, label: NO_SUCH_BOT });
  }
  return options;
}

/**
 * What the host's answers offer for one field, or nothing when the host has not answered
 * (which leaves the field the box it is until it does). The picker follows the agent the
 * holder names, so a model list, an effort list and the agent box cannot end up describing
 * two different agents.
 */
function choiceSpec(field: TeamField, holder: Record<string, unknown>, value: string): ChoiceSpec | null {
  if (field.choice === "bot") {
    const listed = read(botChoices);
    if (listed === null || listed.state !== "ready") return null;
    return { options: botOptions(listed.bots, value), allowDefault: false, allowOther: false };
  }
  const answers = read(agentChoices);
  if (answers === null || answers.state !== "ready") return null;
  if (field.choice === "agent") {
    return { options: optionsFor(answers.agents.map((entry) => entry.agent), value), allowDefault: false, allowOther: false };
  }
  const named = holder["agent"];
  const agent = typeof named === "string" ? named : "";
  const record = answers.agents.find((entry) => entry.agent === agent);
  if (field.choice === "model") {
    if (agent === "claude") return { options: optionsFor(CLAUDE_MODELS, value), allowDefault: true, allowOther: true };
    if (record === undefined) return { options: optionsFor([], value), allowDefault: true, allowOther: true };
    if (Array.isArray(record.models)) return { options: optionsFor(record.models, value), allowDefault: true, allowOther: true };
    if (record.models === "unlistable") return { options: optionsFor([], value), allowDefault: true, allowOther: true };
    return {
      options: optionsFor([], value),
      allowDefault: true,
      allowOther: true,
      note: `${agent} should list its models, and this computer could not read them: ${record.models.failure}`,
    };
  }
  // The model the holder names narrows the list to what that model accepts, as validation does.
  const model = typeof holder["model"] === "string" ? holder["model"].trim() : "";
  const forModel = model === "" ? undefined : record?.modelEfforts?.[model];
  return { options: optionsFor(forModel ?? record?.efforts ?? UNKNOWN_EFFORTS, value), allowDefault: true, allowOther: false };
}

/**
 * The picker one host-list field offers: the host's choices, the file's own value when the
 * list does not hold it (so a value from the file is never lost), "Agent default" where the
 * key may be absent (which takes the key out), and "Other…" where the value is free-form
 * (which reveals a box to type a value in). A member's own Agent picker adds "Orca default",
 * which writes the blank the file holds when it names no agent, because Orca runs such a
 * member on the agent of the bot it is dispatched from; a fallback's Agent picker keeps
 * "None" instead, because a fallback needs an agent.
 *
 * A picker's whole list of choices travels to the host as one prop, and the host drops any
 * prop over 1,024 characters, taking every other choice down with it. So a choice too long
 * to be carried is left out, exactly as the team file picker leaves out an oversized path,
 * and a value from the file that long is drawn by the box the too-long rule owns instead.
 */
function choiceControl(field: TeamField, doc: Record<string, unknown>, spec: ChoiceSpec): OrcaNode {
  const value = typeof field.read(doc) === "string" ? String(field.read(doc)) : "";
  const seen = new Set<string>();
  const listed: { value: string; label: string }[] = [];
  for (const each of spec.options) {
    if (each.value === "" || each.value.length > MAX_PROP || each.label.length > MAX_PROP || seen.has(each.value)) continue;
    seen.add(each.value);
    listed.push({ value: each.value, label: clipProp(each.label) });
  }
  // The agent picker of a nested object carries the choice that ends the object whole. The schema
  // needs that object to name an agent and a sentence, so an agent taken out of it on its own would
  // leave an answer no save could write, and a second run a person put in and no longer wants has to
  // be able to end as a member that never had one. A member's own agent carries no such choice: a
  // member with no agent is still a member the file keeps.
  const endsObject = field.group !== undefined && field.choice === "agent";
  // The blank a member's own agent may hold is a choice the picker says in words; a
  // fallback needs its agent, so its picker keeps the "None" that ends the fallback.
  const memberAgent = isMemberAgent(field);
  const options = [
    ...listed,
    ...(memberAgent ? [{ value: CHOICE_ORCA_DEFAULT, label: "Orca default" }] : []),
    ...(spec.allowDefault ? [{ value: CHOICE_DEFAULT, label: "Agent default" }] : []),
    ...(spec.allowOther ? [{ value: CHOICE_OTHER, label: "Other…" }] : []),
    ...(endsObject ? [{ value: CHOICE_NONE, label: "None" }] : []),
  ];
  const typed = read(openEnded).includes(field.path);
  return (
    <Stack key={positionKey(`editor.${field.path}`, 0)} gap="xs">
      <Select
        label={clipProp(field.label)}
        placeholder={field.choice === "agent" ? "choose an agent" : field.choice === "bot" ? "choose a bot" : undefined}
        value={value === "" ? (memberAgent ? CHOICE_ORCA_DEFAULT : endsObject ? CHOICE_NONE : spec.allowDefault ? CHOICE_DEFAULT : undefined) : value}
        options={options}
        disabled={read(busy)}
        onChange={(next: string) => {
          if (next === CHOICE_OTHER) {
            update(openEnded, (paths) => (paths.includes(field.path) ? paths : [...paths, field.path]));
            return;
          }
          update(openEnded, (paths) => paths.filter((each) => each !== field.path));
          if (next === CHOICE_NONE) {
            void editDraft((target) => dropSection(target, field));
            return;
          }
          void editDraft((target) => (applyEdit(target, field, next === CHOICE_DEFAULT || next === CHOICE_ORCA_DEFAULT ? "" : next), true));
        }}
      />
      {typed ? (
        <Input
          label={clipProp(`${field.label} (typed)`)}
          value={value}
          maxLength={MAX_PROP}
          disabled={read(busy)}
          onChange={(next: string) => void editDraft((target) => (applyEdit(target, field, next), true))}
        />
      ) : null}
      {spec.note === undefined ? null : <Text muted>{clip(spec.note)}</Text>}
      {field.description === undefined ? null : <Text muted>{field.description}</Text>}
    </Stack>
  );
}

/**
 * The worker's reason a list this field wants could not be read, drawn under the field that is a
 * box because of it. No answer draws nothing here: the lines above the body already name a
 * request nobody answered, and a second claim about the same silence would be one more than this
 * panel owns. A field that failed for its own reason - the bot listing is the worker's read, not
 * the host gather - says that reason, and says what the person may still do: the box keeps the
 * value the file holds, so another field can be edited and saved around it.
 */
function gatherNote(field: TeamField): OrcaNode {
  if (field.choice === "bot") {
    const listed = read(botChoices);
    if (listed === null || listed.state !== "failed") return null;
    return (
      <Text muted>
        {clip(`This computer could not say which bots Orca has: ${listed.reason}. The box keeps the id the file holds, and Reload asks Orca again.`)}
      </Text>
    );
  }
  const answers = read(agentChoices);
  if (answers === null || answers.state !== "failed") return null;
  return (
    <Text muted>
      {clip(`This computer could not say which agents it has: ${answers.reason}. Fill the box in, and Reload asks the host again.`)}
    </Text>
  );
}

/** The panel has asked and heard nothing back yet. This is the panel's own state, not the file's. */
function Asking(): OrcaNode {
  return <EmptyState title="Asking the worker" description="The panel has asked which team file the plugin resolves. What the worker answers appears here." icon="bot" />;
}

/** The request went out and did not answer. Absence is still not claimable here. */
function NoAnswer(): OrcaNode {
  return (
    <EmptyState
      title="No answer about the team file"
      description="The panel asked which team file the plugin resolves, and that request did not answer. The reason is named above, and Reload asks again."
      icon="bot"
    />
  );
}

/** The worker has not finished its first check, so it has said nothing about any file. */
function NotCheckedYet(): OrcaNode {
  return <EmptyState title="The first check has not finished" description="The worker has not yet said which team file the plugin resolves, so this panel has nothing to draw about it." icon="bot" />;
}

/**
 * The one sentence this panel says when there is no team file, exported so the test can hold the
 * rendered description to it by string equality instead of forbidding the readings somebody
 * thought to ban: equality is where that check stops (main:dev-docs/decisions.md:1000, D72), and one
 * constant per owned sentence is the shape the bar's `OPEN_TEAM_SENTENCE` set (main:dev-docs/decisions.md:941,
 * D27). It states an absence and names an action; it is not a status and claims nothing about a
 * file, a count or a check. The owner approved these words as written.
 */
export const NO_TEAM_FILE_SENTENCE = "No agent team file yet. Ask your agent about Agent Profiles - say: \"create my first agent team.\"";

/**
 * The only screen allowed to say there is no team file. The worker reached it by walking from the
 * working directory up to the root, listing every directory it could, and finding no
 * `.team.json` in any of them. Any other state - a directory it could not open, a file it could
 * not read, two files it would not choose between - says something else, and this EmptyState must
 * not appear there.
 *
 * `none` is the only state that may say there is no team file (main:dev-docs/decisions.md:958, D56), and
 * advice here belongs to this surface because this surface is the one that searched
 * (main:dev-docs/decisions.md:1082, D61). The Team files card beside this body keeps its own sentence
 * naming the directory the walk ran up from; the body's sentence is the owner's, and it names the
 * agent as the thing to ask, which a person standing at this panel can do.
 *
 * The one button this screen offers is "Create a team", and it is the shortest way to the section
 * that starts one: the section sits at the top of the Team tab, so the press moves the screen there
 * and opens it. A person who would rather look first can reach the same section by pressing the
 * Team tab itself, which stays open whatever the file turns out to be.
 */
function NoTeamFile(): OrcaNode {
  return (
    <EmptyState title="No team file" description={NO_TEAM_FILE_SENTENCE} icon="bot">
      {/* The one press this screen offers: it moves to the Team tab and opens the section that
          starts a team, which is where starting one now lives. */}
      <Button {...PRIMARY_BUTTON} icon="add" onPress={startNewTeam}>
        Create a team
      </Button>
    </EmptyState>
  );
}

/** Stand on the Team tab with the section that starts a team open, as a press of its title does. */
function startNewTeam(): void {
  set(startingTeam, true);
  set(tab, TAB_TEAM);
  openNewTeamSection(ask, options);
  void refreshStartFiles();
}

async function refreshStartFiles(): Promise<void> {
  const known = await ask(TEAM_LIST_REQUEST, () => plugin.request(TEAM_LIST_REQUEST, requested(), options()), (next) => set(listing, next));
  if (known?.aimed?.reason === "no file at this path") {
    await ask(TEAM_LIST_REQUEST, () => plugin.request(TEAM_LIST_REQUEST, undefined, options()), (next) => set(listing, next));
  }
  await pruneMissingRecentFiles(known ?? null);
}

/**
 * Two or more `.team.json` files in the directory the search reached. This is not absence - the
 * worker found candidates, which is the opposite - and it is not a team: the plugin will not pick
 * one, because installing a team whose name happened to sort first is acting on a choice nobody
 * made. So the names are shown, sorted, and nothing is counted about any of them.
 */
function MoreThanOneTeamFile({ dir, names }: { dir: string; names: readonly string[] }): OrcaNode {
  return (
    <Card title="More than one team file" description={clipProp(dir)}>
      <Stack gap="sm">
        <List label="Candidates">
          {[...names].sort((left, right) => left.localeCompare(right)).map((name, index) => (
            <ListItem key={positionKey("candidate", index)} title={clipProp(name)} description={clipProp(`${dir}/${name}`)} />
          ))}
        </List>
        <Text muted>
          The plugin will not choose between these. Keep one `.team.json` file in this directory, or type the path of the one you
          mean into the Team file box and press Open.
        </Text>
      </Stack>
    </Card>
  );
}


/**
 * The form's own absence, in the worker's words. The controls are filled from the document the
 * worker handed over, so a team the worker answers with can arrive with no document beside it
 * and the worker's reason for that. The heading, the path and the two lists beside this line
 * come from the team answer alone and stay drawn; this says why the fields are missing, so a
 * person reads the reason the worker gave rather than choosing one.
 */
function missingDocument(): OrcaNode {
  const opened = read(document);
  if (opened === null || opened.state !== "unavailable") return null;
  return (
    <Callout tone="warning" title="The form has no document to fill" icon="warning">
      <Text muted>{clip(opened.reason)}</Text>
    </Callout>
  );
}

/**
 * The panel's own words for a pair of lines no one text child can hold.
 *
 * The worker composes the pair from two paths the owner chose, so only the owner can shorten
 * them, and the length is the fact they cannot see for themselves. The lines are not repeated
 * here: a fragment of one is precisely what this screen refuses to draw.
 */
function tooLongToDraw(longest: number): string {
  return `The longer of the two lines runs to ${String(longest)} characters, which is too long to show here. Pasted, a line this screen cut to fit would register a tool that starts something other than this plugin's server, so no part of it is drawn. Open the team file from a folder with a shorter name, and the lines come back.`;
}


/**
 * The words this screen has for one bot: the name its owner gave it, which Orca's own listing
 * carries beside the id the file holds. The id never appears here, so a screen that has no
 * listing to read, or a listing that holds no such id, says the bot is one Orca does not list
 * rather than falling back to the id.
 */
function botWords(id: string): string {
  const listed = read(botChoices);
  const known = listed?.state === "ready" ? listed.bots.find((bot) => bot.id === id) : undefined;
  return known === undefined ? NO_SUCH_BOT : botNameWords(known.name);
}

/** The line naming the bot the missing-bot callout is about, drawn under that callout's reason. */
function botLine(id: string): OrcaNode {
  return <Text muted>{clip(`Lead bot: ${botWords(id)}`)}</Text>;
}

/**
 * The words one confirm uses for the bot it would write: the name the worker read off Orca's
 * listing. An answer with no name to give falls back to what this screen can read of the same
 * listing, so no confirm, result or refusal of an install can put a bot id in front of a person.
 */
function confirmBotWords(answer: { bot: string; botName: string }): string {
  const named = answer.botName.trim();
  return named === "" || named === answer.bot ? botWords(answer.bot) : named;
}

/** The one bot file that holds the lead prompt, by the name it carries inside the bot's folder. */
const LEAD_PROMPT_FILE = /(^|[/\\])SOUL\.md$/;

/**
 * Whether this confirm would put new bytes on the lead prompt. The worker's list holds only the
 * files whose bytes would change, so the prompt's standing in that list is the whole of the claim:
 * a bot that already holds these bytes is not told it is about to lose them.
 */
function wouldReplaceLeadPrompt(answer: { files: readonly BotInstallFile[] }): boolean {
  return answer.files.some((file) => LEAD_PROMPT_FILE.test(file.path));
}

/**
 * Whether an Install press would leave the bot exactly as it stands: no file's bytes would change,
 * and no tool waits to be registered. The screen says this in one line rather than asking about a
 * write that has nothing in it.
 */
function nothingWouldChange(answer: { files: readonly BotInstallFile[]; registerTool: boolean }): boolean {
  return answer.files.length === 0 && !answer.registerTool;
}

/**
 * Whether the header's Install press carries the fill.
 *
 * The panel draws one filled button at a time, and it is the write the person is being asked to
 * make: the confirm's Confirm while the confirm stands, and the Install itself while the screen
 * reads a team. On the screen that says there is no team file at all, the press that puts a first
 * team down takes the fill instead, because there the header's press has no file to save and two
 * filled buttons would otherwise sit side by side. Every other press is outlined, so it reads as a
 * button without competing with the one: the section that starts a team repeats what the empty
 * state's press asks for, and a repeated ask never takes the fill.
 */
function installHoldsTheFill(): boolean {
  if (read(botInstall)?.state === "confirm") return false;
  return read(detail)?.state !== "none";
}

/**
 * The bot these bytes are already installed on, in the words the card says it in, or nothing when
 * the panel holds no such answer.
 *
 * The worker's answer is about the bytes it was shown, so it is read only while the screen still
 * holds those very bytes: another file, or an edit nobody saved, is a different thing to install,
 * and the press that would write it stands ready.
 */
function botHoldsTheseBytes(): string | null {
  const held = read(botHoldsTeam);
  if (held === null) return null;
  const opened = read(document);
  if (opened === null || opened.state !== "document") return null;
  if (held.against !== `${opened.path}|${opened.hash}`) return null;
  if (changesForDraft().length > 0) return null;
  return confirmBotWords(held);
}

/**
 * The one card that puts this team on the lead's bot.
 *
 * One button, one confirm, two presses. The press of Install asks the worker what would change and
 * draws the answer as the one question a person can answer: which bot, and the two things an
 * install does to it that they cannot see for themselves. Each of those two lines stands only where
 * this press would do the thing it says. The press of Confirm saves the team file and then writes
 * those bytes; Cancel closes the question without a request of any kind, so a screen that was only
 * looked at has written nothing. Where nothing would change, the card says the bot already has this
 * team rather than asking the question again.
 *
 * The panel asks the worker's read-only question when it opens a file, on Reload and after install.
 * When the bot holds these bytes, a success line replaces the card until the next edit.
 *
 * No path and no member count is drawn. What the press writes is the plan the worker made, and the
 * person chooses that plan by pressing Confirm, not by reading a list of files back to it. The bot
 * is named as its owner named it, because Orca refuses a second bot with a name already in use, so
 * the name alone says which bot is meant while the id stays in the file and the request.
 *
 * The press waits for a bot. While the draft names none there is no folder to write into, so the
 * button is disabled and the line beside it says "Choose a bot to install"; a choice made in the
 * Team tab's Bot picker readies it at once, saved or not, because the install is asked about the
 * bytes on screen.
 *
 * The press also waits for the profiles that cannot be launched. While the screen still holds the
 * bytes the worker checked, the lines its install refuses are listed by name in the callout under
 * this card, the button is disabled, and the line beside it says "Fix the line below to install". An
 * edit ends that too, because those are bytes the worker has not judged: the press goes live and the
 * worker answers it, refusing the team itself if a profile still has no agent.
 */
function BotInstallCard(): OrcaNode {
  const answer = read(botInstall);
  const waiting = read(busy) || saving;
  const confirming = answer?.state === "confirm";
  const opened = read(document);
  const hasDocument = opened !== null && opened.state === "document";
  const chosen = chosenBot() !== "";
  const settled = botHoldsTheseBytes();
  const spent = answer?.state === "installed";
  if (spent || (settled !== null && answer === null)) {
    const name = spent ? botWords(answer.bot) : settled;
    return (
      <Stack gap="sm">
        <Text>{clip(`Installed on ${name}.`)}</Text>
        {spent ? (
          <Callout tone="success" title="Bot configured" icon="check">
            <Text muted>{clip(`Start a new chat with ${name} so it picks up the team.`)}</Text>
          </Callout>
        ) : null}
      </Stack>
    );
  }
  // The lines this install refuses, read while the screen still holds the very bytes the worker was
  // shown. An edit is bytes nobody has checked, so the press comes back and the worker judges them,
  // refusing the team on its own if a profile still has no agent.
  const checked = read(detail);
  const blockers = checked !== null && checked.state === "team" && changesForDraft().length === 0 ? installBlockers(checked.issues) : [];
  return (
    <Card title="Install to bot" description={clipProp("Save the team and install it on the lead bot.")}>
      <Stack gap="sm">
        {/* Five things take this press away, each for a reason a person can act on: a confirm
            stands, so the question on screen is the one to answer; no bot is chosen, so there is
            no folder to write into and the line beside the button says what it waits for; the
            worker's own read-only answer says these bytes would change nothing, which an edit ends;
            this very press has been spent, and the bot is configured; or the check holds a profile
            that cannot be launched, which the callout below the card lists by name. */}
        <Row gap="sm" align="center" wrap>
          <Button
            {...(installHoldsTheFill() ? PRIMARY_BUTTON : SECONDARY_BUTTON)}
            disabled={waiting || confirming || !hasDocument || !chosen || spent || settled !== null || blockers.length > 0}
            onPress={() => void requestInstall()}
          >
            Install to bot
          </Button>
          {hasDocument && !chosen ? <Text muted>Choose a bot to install</Text> : blockers.length > 0 ? <Text muted>Fix the line below to install</Text> : null}
        </Row>
        {answer === null ? null : answer.state === "confirm" ? (
          <Stack gap="xs">
            {/* The question this press asks, in the words a person answers it with. A bot that
                already holds every byte is told so instead of being asked the question again. */}
            {nothingWouldChange(answer) ? (
              <Text muted>{clip(`${confirmBotWords(answer)} already has this team.`)}</Text>
            ) : (
              <Text>{clip(`Install this team on ${confirmBotWords(answer)}?`)}</Text>
            )}
            {/* Each line below stands only where this press would do the thing it says. The lead
                prompt is replaced only when new bytes would land on the file that holds it, and
                the tool is added only while the bot has no such tool registered, which is also the
                one case where an empty file list still means a press that changes something. */}
            {wouldReplaceLeadPrompt(answer) ? (
              <Text muted>
                {clip(`This replaces ${confirmBotWords(answer)}'s SOUL.md (who the bot is and how it works) with the team's lead prompt.`)}
              </Text>
            ) : null}
            {answer.registerTool ? (
              <Text muted>{clip(`This adds the profiles tool to ${confirmBotWords(answer)}.`)}</Text>
            ) : null}
            <Row gap="sm" align="center" wrap>
              <Button {...PRIMARY_BUTTON} disabled={waiting} onPress={() => void confirmInstall()}>
                Confirm
              </Button>
              <Button {...SECONDARY_BUTTON} icon="close" disabled={waiting} onPress={() => set(botInstall, null)}>
                Cancel
              </Button>
            </Row>
          </Stack>
        ) : answer.state === "missingBot" ? (
          <Callout tone="warning" title="Create the lead bot first" icon="warning">
            <Text muted>{clip(answer.reason)}</Text>
            {botLine(answer.bot)}
          </Callout>
        ) : answer.state === "refused" ? (
          <Callout tone="warning" title="Install refused" icon="warning">
            <Text muted>{clip(answer.reason)}</Text>
          </Callout>
        ) : answer.state === "stale" ? (
          <Callout tone="warning" title="Press Install again" icon="warning">
            <Text muted>{clip(answer.reason)}</Text>
          </Callout>
        ) : answer.state === "partial" ? (
          <Callout tone="warning" title="Install incomplete" icon="warning">
            <Text muted>{clip(answer.reason)}</Text>
          </Callout>
        ) : null}
      </Stack>
    </Card>
  );
}

/**
 * The one instruction that binds the lead's bot to the file on screen.
 *
 * Both lines are the worker's, drawn whole. The paths, the bot and the server the command starts
 * are facts about the owner's disk that only the worker reads, so a screen that rebuilt a line
 * would be free to name a file the worker never confirmed. Neither line is handed over as a prop:
 * a prop over 1,024 characters does not merely clip, it discards the rows drawn beside it, and a
 * command cut short registers a server nobody chose. Each is therefore drawn as a text child,
 * where the host's limit is the far larger one a text node may carry. Nothing here is a control:
 * the panel hands the lines over and runs none of them.
 *
 * A state that carries no command says so, and draws no line, which is what keeps a refusal from
 * surviving on the screen as half a command. A pair too long for one text child is withheld the
 * same way: a line this screen cut to fit is not the command either, and the remove line alone
 * would clear a bot and leave it with nothing to put back.
 */
function BindCommandCard(): OrcaNode {
  const answer = read(bind);
  if (answer === null) return null;
  if (answer.state !== "ready") {
    return (
      <Callout tone="warning" title="No bind command to hand over" icon="warning">
        <Text muted>{clip(answer.reason)}</Text>
      </Callout>
    );
  }

  // What one text child may carry is the bound, and this check is what lets the two commands
  // below be drawn unclipped: `clip` would end a longer line at `MAX_TEXT` with an ellipsis, and
  // the ellipsis would be the only sign the owner could see.
  const tooLong = Math.max(answer.addCommand.length, answer.removeCommand.length);
  if (tooLong > MAX_TEXT) {
    return (
      <Callout tone="warning" title="The bind command is too long to show" icon="warning">
        <Text muted>{tooLongToDraw(tooLong)}</Text>
      </Callout>
    );
  }
  return (
    <Card
      title="Bind the lead to this file"
      description={clipProp("Paste these in a terminal, in this order. The panel hands the lines over and runs none of them.")}
    >
      <Stack gap="sm">
        <Stack gap="xs">
          <Text muted>A bot that already carries this plugin's tool needs it taken off first:</Text>
          <Code block>{answer.removeCommand}</Code>
        </Stack>
        <Stack gap="xs">
          <Text muted>Then this registers the tool on the lead bot the saved file names:</Text>
          <Code block>{answer.addCommand}</Code>
        </Stack>
      </Stack>
    </Card>
  );
}

/**
 * The lines the worker counted, listed in the order it counted them.
 *
 * The header badge's digit is this list's length, so wherever the panel numbers problems it also
 * shows them: a digit with no lines under it is a number the answer never surfaced, which is what
 * ruling §7.2 refuses ("the bar's count equals the panel's listed problem lines"). The rows are
 * keyed by position for the same reason every other list here is, and `tests/panel.test.ts` holds
 * the digit and these rows to be one quantity in every state that numbers.
 */
function CountedLines({ lines, layers }: { lines: readonly string[]; layers?: Map<string, TeamStatusIssue["layer"] | undefined> }): OrcaNode {
  if (lines.length === 0) return null;
  return (
    <Stack gap="xs">
      {lines.map((line, index) => {
        const layer = layers?.get(line);
        return (
          <Row key={positionKey("blocking", index)} gap="sm" align="start" wrap>
            {layer === undefined ? null : <Text muted>{layer}</Text>}
            <Text>{clip(line)}</Text>
          </Row>
        );
      })}
    </Stack>
  );
}

/**
 * What a refusal did to the person's file.
 *
 * The sentence is the worker's (`FILE_LEFT_AS_IT_IS`) rather than this screen's, because only the
 * worker holds the write path: a panel that promised nothing had changed would be claiming an act
 * it cannot see. Every card that refuses a file carries it, and no refusal in this plugin writes -
 * the three read paths only ever read, and the one write returns before a byte is asked for.
 */
function LeftAsItIs(): OrcaNode {
  return <Text muted>{`${FILE_LEFT_AS_IT_IS}.`}</Text>;
}

/** What the worker counted, as it worded it. Empty until a check has said there is anything. */
function countedLines(): string[] {
  return read(status)?.problems ?? [];
}


