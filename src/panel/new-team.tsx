// Starting a team from a shipped preset, in the panel's "New team" section.
//
// The presets are the worker's to hold. This file is in the panel's bundle, and the way a panel's
// bundle stays a panel's bundle is to ask rather than to read (amendment 53): the picker is filled
// from what `newTeamPreview` answers, so no preset data and no schema cross into the bytes the
// renderer loads, which is what `tests/panel.test.ts` measures. These two requests are the only
// place a shipped preset reaches a surface.
//
// The section sits at the top of the Team tab, and it is closed when the panel opens: closed is what
// keeps the listing from being asked until somebody means to start a team, because a closed
// Collapsible holds its contents out of the tree, so the picker, the box and the button exist only
// from the press that opens them. The Team tab is drawn whatever the panel is reading, including
// when no team file is open, because that is the moment a person needs it, and the empty state's
// "Create a team" button arrives here with the tab already open on it.
//
// The screen shows only what the worker answered. Choosing a preset is a request for that preset,
// and the answer decides what is drawn: the team's name and its member names when the worker has a
// copy to hand over, and the worker's own reason when it has none. Nothing here reads a roster out
// of a preset's name, so a refusal previews nothing and offers nothing to create.
//
// `Create team` waits for both halves of the order, the preset that was shown and the name typed
// for it, and one press sends one `createTeam` carrying that text as the file to make. A person who
// spells a path instead of naming a team is answering the same box in full, and gets it as given.
// A press that finds one already out with the worker sends nothing: putting the same bytes down
// twice is one act done twice, with two answers to show for it. `saved` means the worker wrote the
// copy at the file it settled on and read it back, so the panel opens that file by the path the
// answer carries, exactly as a press of Open opens any other, and the next panel of this plugin
// opens on it. `refused` is the worker answering and declining, which is an answer and
// not a breakdown: the chosen preset and the typed text stay where they are, and the worker's own
// reason is what a person reads.
//
// The line under the box names the file `Create team` puts down, and it is asked of `typedTeamFile`
// rather than spelled out here: a name is slugged on its way to the disk, so the line carries the
// slugged file the create writes; a name with nothing to slug from, a path the create would refuse
// as not absolute, and a path it would refuse for its name are answered with `emptyNameRefusal`,
// `fullPathRefusal` and `teamFileSuffixRefusal`, the very sentences the press would be answered
// with. An empty box draws no line at all: its own placeholder names the two things it accepts, and
// a rule standing over a button nobody has pressed is advice rather than a fact. The home is written
// `~` because a panel is a browser sandbox with no home directory of its own and that is how a person
// spells theirs. The same sandbox has no host to ask whether a path is absolute, so the hint asks the
// half of that rule every host accepts, which is the half every worker's host accepts too.

import {
  atom,
  Button,
  Collapsible,
  Heading,
  Input,
  List,
  ListItem,
  Row,
  Select,
  Stack,
  Text,
  plugin,
  read,
  set,
} from "orca";
import type { OrcaNode } from "orca";
import {
  CREATE_TEAM_REQUEST,
  NEW_TEAM_PREVIEW_REQUEST,
  type CreateTeamInput,
  type NewTeamPreview,
  type SetMemberResult,
} from "../shared/protocol.ts";
import { ORCA_ROOT_DIR_NAME, TEAM_FILE_SUFFIX, emptyNameRefusal, fullPathRefusal, teamFileSuffixRefusal, typedTeamFile, type PathRoots } from "../shared/paths.ts";

/**
 * The panel's own request helper, handed down so a failure is named by the request that failed.
 * An unanswered request is said on the screen above this section, beside every other one.
 */
export type AskRequest = <T>(name: string, run: () => Promise<T>, put: (value: T) => void) => Promise<T | undefined>;

export type NewTeamSectionProps = {
  /** One request, answered or named by the panel's notice line. */
  ask: AskRequest;
  /** The panel's abort signal, so a request still out when Orca closes the panel is dropped. */
  options: () => { signal?: AbortSignal } | undefined;
  /** Aim the panel at this file the way a press of Open does: the box, the requests, the memory. */
  openFile: (path: string) => void;
};

// The two host limits, the same ones `src/panel/panel.tsx` holds for the rest of the screen: a text
// child over 16 KiB refuses the whole render, and a string carried as a prop has a far tighter
// limit, past which Orca discards more than the one string. Every value this section draws comes from
// the worker's answer, so none of them has a length this file measured.
const MAX_TEXT = 3_000;
const MAX_PROP = 1_024;

const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
/** A text child. */
const clip = (text: string): string => cut(text, MAX_TEXT);
/** A prop the host validates: labels, options, titles, descriptions. */
const clipProp = (text: string): string => cut(text, MAX_PROP);

/** Keys for the rows this section draws: positional, as every other list on this screen is. */
const rowKey = (prefix: string, index: number): string => `${prefix}.${String(index)}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const textAt = (holder: Record<string, unknown>, key: string): string => {
  const value = holder[key];
  return typeof value === "string" ? value : "";
};

/** The team name the handed-over copy carries, read from the document rather than validated. */
const teamNameOf = (document: Record<string, unknown>): string => textAt(asRecord(document["team"]), "name");

/** The member names the handed-over copy carries, in the copy's own order, with the nameless left out. */
const memberNamesOf = (document: Record<string, unknown>): string[] => {
  const members = document["members"];
  if (!Array.isArray(members)) return [];
  return members.map((entry) => textAt(asRecord(entry), "name")).filter((name) => name !== "");
};

/** One preset on offer: the id a create is asked with, the name the picker shows, its one description. */
type OfferedPreset = NewTeamPreview["presets"][number];

const presets = atom<readonly OfferedPreset[]>([]);
/** The worker's reason for a listing it could not offer, which is what stands in the picker's place. */
const listingLine = atom<string | null>(null);
/** The preset the person chose, empty until they choose one. */
const chosen = atom("");
/** The answer for that one preset: the copy to preview, or the worker's reason there is none. */
const preview = atom<NewTeamPreview | null>(null);
/** The new team's box: the name the person gives the team, or the path of the file to make. */
const pathDraft = atom("");
/** The last create the worker answered, kept so a refusal can be read beside the button. */
const createAnswer = atom<SetMemberResult | null>(null);
/** Whether the section is open. Closed at first, and closed is what asks nothing. */
const sectionOpen = atom(false);
/**
 * Whether a create is out with the worker, as the screen shows it. `creating` beside it is the fact
 * about one gesture, read at the press, which is what makes a second press send nothing; this atom is
 * the same fact as the controls see it, so the button is drawn disabled while the file is being put
 * down. Neither is persisted: a create nobody meant is not a preference to carry to the next panel.
 */
const pending = atom(false);
let creating = false;

/**
 * Forget everything the section holds. The panel that opens has been shown no preset and typed into
 * no box, so it starts closed with an empty picker, and a remembered path or refusal would be a
 * half-finished order somebody else started.
 */
export function resetNewTeam(): void {
  set(presets, []);
  set(listingLine, null);
  set(chosen, "");
  set(preview, null);
  set(pathDraft, "");
  set(createAnswer, null);
  set(sectionOpen, false);
  set(pending, false);
  creating = false;
}

/** Whether the worker handed over a copy of the chosen preset, which is all this screen may preview. */
function shownPreview(answer: NewTeamPreview | null): answer is NewTeamPreview & { team: Record<string, unknown> } {
  return answer !== null && answer.refusal === undefined && isRecord(answer.team);
}

/**
 * What the preset line of the screen says, which is never more than what the worker answered: the
 * listing's own reason, the wait for one preset's answer, the worker's reason that preset has no
 * copy, or the copy's own name and roster. With no copy and no reason the line says the answer
 * carried neither, because a cause chosen here would be a fact nobody established.
 */
function presetSaid(chosenId: string, answer: NewTeamPreview | null): OrcaNode {
  const line = (words: string): OrcaNode => <Text muted>{clip(words)}</Text>;
  if (chosenId === "") {
    // With no preset chosen there is nothing to preview. The only line drawn is the worker's own
    // reason it has nothing on offer, which is a fact about the plugin rather than advice.
    const reason = read(listingLine);
    return reason === null ? null : line(reason);
  }
  if (answer === null) return line("Asking the worker for that preset.");
  if (answer.refusal !== undefined) return line(answer.refusal);
  if (!shownPreview(answer)) return line("The worker answered with no team to preview for that preset.");
  return (
    <Stack gap="xs">
      <Heading level={3}>{clip(teamNameOf(answer.team))}</Heading>
      <List label="Members">
        {memberNamesOf(answer.team).map((name, index) => (
          <ListItem key={rowKey("new-team-member", index)} title={clipProp(name)} />
        ))}
      </List>
    </Stack>
  );
}

/** The host options every request the section sends carries: the panel's abort signal. */
type AskOptions = () => { signal?: AbortSignal } | undefined;

/**
 * Ask the worker what it has on offer. The listing is the picker's only source, and an answer that
 * carries none leaves it empty.
 */
function askForListing(ask: AskRequest, options: AskOptions): void {
  void ask(NEW_TEAM_PREVIEW_REQUEST, () => plugin.request(NEW_TEAM_PREVIEW_REQUEST, undefined, options()), (answer) => {
    set(presets, Array.isArray(answer.presets) ? answer.presets : []);
    set(listingLine, answer.refusal ?? null);
  });
}

/**
 * Open the box the way its title does, and ask for the listing as a press does, so the screen that
 * opens is the one a press leaves rather than a box over an empty picker. `orca plugin check`
 * renders the panel without a gesture, and the fixture that names this screen is mounted open
 * through here; a person's press goes through `onToggle` below.
 */
export function openNewTeamSection(ask: AskRequest, options: AskOptions): void {
  set(sectionOpen, true);
  if (read(presets).length === 0 && read(listingLine) === null) askForListing(ask, options);
}

/**
 * The section's shell. A closed one draws nothing at all beside its title: the kit keeps a closed
 * Collapsible's contents out of what it draws, and holding them back here as well keeps the tree free
 * of a picker and a button that nobody has asked for yet, which is what the panel's own sweep over
 * the labels in the tree reads. Opening is also what asks the worker what it has on offer.
 */
export function NewTeamSection(props: NewTeamSectionProps): OrcaNode {
  const onToggle = (open: boolean): void => {
    set(sectionOpen, open);
    if (open && read(presets).length === 0 && read(listingLine) === null) askForListing(props.ask, props.options);
  };

  const open = read(sectionOpen);
  return (
    <Collapsible
      title="New team"
      description={clipProp("start from a preset the worker hands over; no file is written until Create team is pressed")}
      open={open}
      onChange={onToggle}
    >
      {open ? <NewTeamControls {...props} /> : null}
    </Collapsible>
  );
}

/**
 * The roots the hint spells a saved path under. A panel has no home directory of its own to ask,
 * and `~` is how a person spells theirs, so the promise reads the way the path would be typed at a
 * shell. `orcaRoot` travels with every `PathRoots`; this rule reads only the home.
 */
const SHOWN_ROOTS: PathRoots = { home: "~", orcaRoot: `~/${ORCA_ROOT_DIR_NAME}` };


/**
 * What the line under the box says about the file the next press of `Create team` puts down.
 *
 * It is what `createTeam` will do with the same text, asked of the rules the create writes and
 * refuses by, so a person reads the file they are about to get rather than a template: the slugged
 * file under the teams folder behind a name, the text itself behind a path that names one file,
 * and the worker's own refusal behind a name with nothing to slug, a path that is not absolute, or
 * a path whose name no team tool will ever open. Every one of those refusals is the sentence the
 * press would be answered with, so the line under the box never promises a path the create would
 * refuse.
 */
function savePathLine(typed: string): string | null {
  const aim = typedTeamFile(SHOWN_ROOTS, typed.trim());
  // Nothing typed, nothing to say. The box's own placeholder names the two things it accepts, and
  // a standing rule above a button nobody has pressed yet is advice, not a fact.
  if (aim.kind === "search") return null;
  if (aim.kind === "empty") return emptyNameRefusal(SHOWN_ROOTS);
  if (aim.name !== undefined) return `Saved as ${aim.path}.`;
  // The two write gates a typed path has to clear, in the order the create asks them: the path has
  // to name one file, and that file has to be a team file's name. The hint has no host to ask
  // whether a path is absolute, so it asks the host-blind half of the first rule, which every
  // worker's host accepts.
  const refusal = fullPathRefusal(aim.path) ?? teamFileSuffixRefusal(aim.path);
  return refusal !== undefined ? refusal : `A full path is used as it stands: ${aim.path}.`;
}

/** The picker, the preview, the new file's box, and the one press that asks for the create. */
function NewTeamControls(props: NewTeamSectionProps): OrcaNode {
  const choosePreset = (presetId: string): void => {
    set(chosen, presetId);
    set(preview, null);
    // A new preset is a new order, so the reason the worker gave against the last one stops being
    // the line a person is reading.
    set(createAnswer, null);
    void props.ask(NEW_TEAM_PREVIEW_REQUEST, () => plugin.request(NEW_TEAM_PREVIEW_REQUEST, { presetId }, props.options()), (answer) => {
      set(preview, answer);
    });
  };

  const pressCreate = async (): Promise<void> => {
    // A press while a create is out with the worker sends nothing, whatever the button was drawn as.
    if (creating) return;
    const presetId = read(chosen);
    const answer = read(preview);
    const named = read(pathDraft).trim();
    if (presetId === "" || !shownPreview(answer) || named === "") return;
    creating = true;
    set(pending, true);
    // The file this person named, not wherever the worker's own search lands: a create sent unaimed
    // would put a team in a directory nobody chose. The box holds a team name or a whole path, and
    // the folder and the extension behind a name are the worker's to add.
    const input: CreateTeamInput = { presetId, target: { path: named } };
    try {
      const result = await props.ask(CREATE_TEAM_REQUEST, () => plugin.request(CREATE_TEAM_REQUEST, input, props.options()), (next) => {
        set(createAnswer, next);
      });
      // `saved` is the worker's confirmation that the bytes are at that file and were read back, so
      // the screen goes to the new file the way it goes to any file a person names. The path comes
      // off the answer rather than out of the box, because a typed name is only the person's half of
      // a file's name and the answer carries the whole of it. A refusal keeps every half of the
      // order where it was, because the file is as it was.
      if (result !== undefined && result.status !== "refused" && result.team.state === "team") {
        props.openFile(result.team.path);
      }
    } finally {
      creating = false;
      set(pending, false);
    }
  };

  const offered = read(presets);
  const answer = read(preview);
  const chosenId = read(chosen);
  const typed = read(pathDraft);
  const lastCreate = read(createAnswer);
  // Whether the worker handed over a copy of the chosen preset, which is all this screen may preview
  // and the only fact that lets `Create team` be pressed.
  const previewed = shownPreview(answer);
  const declined = lastCreate !== null && lastCreate.status === "refused" ? lastCreate.reason ?? "the worker refused the create" : null;
  const canPress = previewed && typed.trim() !== "" && !read(pending) && !creating;
  const pathLine = savePathLine(typed);
  return (
    <Stack gap="sm">
      <Select
        label="Preset"
        placeholder={offered.length === 0 ? "the worker has offered no preset" : "choose a preset"}
        value={chosenId === "" ? undefined : chosenId}
        options={offered.map((preset) => ({ value: preset.id, label: clipProp(preset.name) }))}
        onChange={choosePreset}
      />
      {presetSaid(chosenId, answer)}
      <Input
        label="New team name"
        placeholder={`a team name, or an absolute path for a new ${TEAM_FILE_SUFFIX} file`}
        value={typed}
        maxLength={MAX_PROP}
        onChange={(value) => set(pathDraft, value)}
      />
      {pathLine === null ? null : <Text muted>{clip(pathLine)}</Text>}
      <Row gap="sm" align="center" wrap>
        <Button variant="solid" disabled={!canPress} onPress={() => void pressCreate()}>
          Create team
        </Button>
      </Row>
      {declined === null ? null : <Text muted>{clip(declined)}</Text>}
    </Stack>
  );
}
