// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { applyOverrides, capacityFigures, capacityWarning, INHERIT, recommendationWords, simpleSetting, STAGE_LABELS, type MachineCapacityView, type ModelSuggestion, type ScopeOverrides, type ScopeOverridesPatch, type ScopeValues, type SettingsLevel, type SettingsView, type Stage } from '@sigil-factory/shared';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { plural } from '../format.js';
import { inheritedWords, settingLabel, settingOptions } from '../setting-words.js';
import { SET_HERE, stageWarnings, type RowSpec, type RowState } from '../settings-sections.js';
import { ErrorNote, Info, Titled, useAction, type Sender } from '../ui.js';

/** Where the settings of every level are saved. */
export const OVERRIDES_PATH = '/api/settings/overrides';

type Save = (patch: ScopeOverridesPatch) => Promise<boolean>;

/** The level a section's rows are of, and what they need to show and save its settings. */
export interface SectionLevel {
  /** The project or repo, or null for the whole factory. */
  scope: SettingsLevel;
  /** What the level is called in the names of its controls: "the whole factory", or the project's or the repo's name. */
  name: string;
  /** What the level above is called in a sentence: "the factory", or the project's name. Empty for the whole factory. */
  above: string;
  /** The values in force at the level above. For the whole factory, its own values. */
  inherited: ScopeValues;
  /** What the level sets. For the whole factory, every value it has in force. */
  overrides: ScopeOverrides;
  defaultModel: string;
  /** The models the model boxes suggest: those Claude last listed, with their names, or the built-in list until Claude has been asked. */
  modelSuggestions: ModelSuggestion[];
  /** The zone a daily cap's day is in: the factory's time zone, or UTC. */
  timeZone: string;
  /** What the machine offers the factory, for the row of Jobs at once. */
  capacity: MachineCapacityView;
  took: (view: SettingsView) => void;
}

/**
 * One section of a level's settings: a line for each setting, with its value in words,
 * where the value comes from and a Change button, which opens the row's editor under it.
 * One editor is open at a time. A row with help has an Info button beside its name, and
 * what the section is, and how to read its rows, is behind the one beside its heading.
 *
 * For a project or a repo an editor starts at "Same as …", which shows the value the level
 * inherits; the whole factory is the top level, so its editors offer only values. Every row
 * saves through the section's own way to `OVERRIDES_PATH`, which holds the section's refusal,
 * and the settings as they then stand go to `took`. `children` follow the rows.
 */
export function SettingsSection({
  heading,
  about,
  note,
  rows,
  at,
  opened,
  children,
}: {
  heading: string;
  about?: ReactNode;
  /** How to read the rows, after what the section is. */
  note?: ReactNode;
  rows: RowState[];
  at: SectionLevel;
  /** The row the address opens, if any. */
  opened: string | null;
  children?: ReactNode;
}) {
  const action = useAction();
  const send = action.to(OVERRIDES_PATH);
  // A row the address names opens only for someone who may change it.
  const [open, setOpen] = useState<string | null>(() => (opened !== null && rows.some((row) => row.id === opened) && !send.offer().disabled ? opened : null));
  // Two sections are never shown at once, but an id must be the only one on the page.
  const modelsListId = `known-models-${useId()}`;
  useEffect(() => {
    if (opened !== null) {
      document.getElementById(rowId(opened))?.scrollIntoView?.({ block: 'center' });
    }
  }, [opened]);

  const top = at.scope === null;
  const save: Save = (patch) => send.post<SettingsView>({ ...(at.scope === null ? {} : { project: at.scope.project, ...(at.scope.repo ? { repo: at.scope.repo } : {}) }), overrides: patch }, at.took);
  // The values in force at the level, which a stage's warnings are of. For the whole factory, its overrides are every value.
  const values = applyOverrides(at.inherited, at.overrides);
  const groups = new Set(rows.map((row) => row.group));
  const editor: EditorContext = { ...at, top, send, save, modelsListId };

  return (
    <section className="card stack" aria-label={heading}>
      <Titled
        title={heading}
        about={
          <>
            {about}
            {about && note && ' '}
            {note}
          </>
        }
      />
      {rows.some((row) => row.of.kind === 'model') && (
        <datalist id={modelsListId}>
          {at.modelSuggestions.map((model) => (
            <option key={model.id} value={model.id} label={model.name ?? undefined} />
          ))}
        </datalist>
      )}
      {[...groups].map((group) => (
        <div key={group ?? ''} className="stack gap-4">
          {/* A section that holds more than one group of the registry, such as Safety, heads each. */}
          {groups.size > 1 && group && <h3>{group}</h3>}
          <div className="srows">
            {rows
              .filter((row) => row.group === group)
              .map((row) => (
                <SettingRow
                  key={row.id}
                  row={row}
                  name={at.name}
                  open={open === row.id}
                  toggle={() => setOpen(open === row.id ? null : row.id)}
                  send={send}
                  more={isJobsAtOnce(row) && capacityFigures(at.capacity)}
                  notes={row.of.kind === 'model' ? <ModelNotes stage={row.of.stage} values={values} defaultModel={at.defaultModel} /> : isJobsAtOnce(row) && <CapacityNotes jobs={values.jobsAtOnce} capacity={at.capacity} />}
                >
                  <RowEditor row={row} at={editor} />
                </SettingRow>
              ))}
          </div>
        </div>
      ))}
      {children}
      <ErrorNote error={action.error} />
    </section>
  );
}

/** Whether a row is that of Jobs at once, which shows the recommendation for the machine. */
const isJobsAtOnce = (row: RowSpec) => row.of.kind === 'simple' && row.of.key === 'jobsAtOnce';

/** The id of a row's element, which an address that opens the row scrolls to. */
const rowId = (id: string) => `setting-${id}`;

/**
 * One setting on one line: the Info button of its help, with `more` after the help, its name, its
 * value, where the value comes from, and Change, which opens its editor under it and reads
 * "Changing" while it is open. Change is offered by role: it leads only to a change.
 */
function SettingRow({ row, name, open, toggle, send, more, notes, children }: { row: RowState; name: string; open: boolean; toggle: () => void; send: Sender; more?: ReactNode; notes?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={`${id}-name`} id={rowId(row.id)} className="srow">
      <span className="name">
        {row.help !== null ? (
          <Info about={row.label}>
            <WithCode text={row.help} />
            {more && <> {more}</>}
          </Info>
        ) : (
          <span className="q none" />
        )}
        <span id={`${id}-name`}>{row.label}</span>
      </span>
      <span className={row.code ? 'val mono' : 'val'}>{row.value}</span>
      <span className={row.source === SET_HERE ? 'src here' : 'src'}>{row.source}</span>
      <span className="act">
        <button type="button" className={open ? 'btn on' : 'btn'} aria-label={`Change: ${row.label}, for ${name}`} aria-expanded={open} {...send.offer()} onClick={toggle}>
          {open ? 'Changing' : 'Change'}
        </button>
      </span>
      {notes}
      {open && (
        <div role="group" aria-label={`Change: ${row.label}, for ${name}`} className="editing">
          {children}
          <div className="row">
            <button type="button" className="btn" aria-label={`Close: ${row.label}, for ${name}`} onClick={toggle}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** What an open row's editor needs: its level, whether that is the whole factory, and the section's way to save. */
interface EditorContext extends SectionLevel {
  top: boolean;
  send: Sender;
  save: Save;
  /** The list of models the model boxes suggest. */
  modelsListId: string;
}

/** The editor of one row: today's choices of the setting, the same at every level, saved as each says. */
function RowEditor({ row, at }: { row: RowSpec; at: EditorContext }) {
  const { top, name, inherited, overrides, send, save, timeZone } = at;
  const same = (value: string) => `Same as ${at.above}: ${value}`;
  /** The choices of a row: for a project or a repo, first the one that inherits; for the whole factory, only the values. */
  const withInherited = (inheritedText: string, values: [string, string][]): [string, string][] => (top ? values : [[INHERIT, same(inheritedText)], ...values]);
  const flag = (value: boolean | undefined) => (value === undefined ? INHERIT : value ? 'on' : 'off');
  const fromFlag = (value: string) => (value === INHERIT ? INHERIT : value === 'on');
  const of = row.of;

  switch (of.kind) {
    case 'access':
      return top ? <FactoryWhoMayStart values={overrides} send={send} save={save} /> : <WhoMayStart above={at.above} inherited={inherited} overrides={overrides} send={send} save={save} />;
    case 'model':
      return <StageModel stage={of.stage} at={at} same={same} />;
    case 'notify':
      return (
        <Choice
          label={row.label}
          value={flag(overrides.notifyEvents?.[of.event])}
          send={send}
          options={withInherited(inherited.notifyEvents[of.event] ? 'sent' : 'not sent', [
            ['on', 'Send'],
            ['off', 'Do not send'],
          ])}
          onChange={(value) => void save({ notifyEvents: { [of.event]: fromFlag(value) } })}
        />
      );
    case 'simple':
      break;
  }
  const key = of.key;
  const entry = simpleSetting(key);
  const own = overrides[key];
  const label = settingLabel(entry, top, timeZone);
  const saveLabel = `Save: ${settingLabel(entry, top)}, for ${name}`;
  const fromAbove = inheritedWords(entry, inherited[key]);
  switch (entry.kind) {
    case 'list':
      return (
        <ListChoice
          label={label}
          saveLabel={saveLabel}
          inheritedText={top ? undefined : same(fromAbove)}
          noneText={entry.none}
          listedText={entry.listed}
          boxText={entry.box}
          current={own as string[] | undefined}
          send={send}
          save={(value) => save({ [key]: value } as ScopeOverridesPatch)}
          check={(items) => items.map((item) => entry.itemProblem(item)).find((problem) => problem !== null) ?? null}
        />
      );
    case 'count':
      return (
        <NameChoice
          label={label}
          saveLabel={saveLabel}
          inheritedText={top ? undefined : same(fromAbove)}
          valueText={`A number of ${entry.unit} of its own`}
          boxText={`A number of ${entry.unit} from ${entry.min} to ${entry.max}`}
          current={own === undefined ? undefined : String(own)}
          inputMode="numeric"
          send={send}
          save={(value) => save({ [key]: value === INHERIT ? value : Number(value) } as ScopeOverridesPatch)}
          check={(text) => (/^\d+$/.test(text) && entry.schema.safeParse(Number(text)).success ? null : `Give a whole number from ${entry.min} to ${entry.max}.`)}
        />
      );
    case 'name':
      return (
        <NameChoice
          label={label}
          saveLabel={saveLabel}
          inheritedText={top ? undefined : same(fromAbove)}
          valueText={`A ${entry.what} of its own`}
          boxText={`The name of the ${entry.what}`}
          current={own as string | undefined}
          send={send}
          save={(value) => save({ [key]: value } as ScopeOverridesPatch)}
          check={(text) => entry.itemProblem(text)}
        />
      );
    case 'amount':
      return (
        <ValueChoice
          label={label}
          saveLabel={saveLabel}
          inheritedText={top ? undefined : same(fromAbove)}
          noneText={top ? entry.none : entry.noneHere}
          valueText="An amount in US dollars"
          current={own === undefined ? { mode: INHERIT } : own === null ? { mode: 'none' } : { mode: 'value', text: String(own) }}
          inputMode="decimal"
          send={send}
          save={(value) => save({ [key]: value === INHERIT || value === null ? value : Number(value) } as ScopeOverridesPatch)}
          check={amountProblem}
        />
      );
    default:
      return (
        <Choice
          label={label}
          value={entry.kind === 'switch' ? flag(own as boolean | undefined) : ((own as string | undefined) ?? INHERIT)}
          send={send}
          options={withInherited(fromAbove, settingOptions(entry))}
          onChange={(value) => void save({ [key]: entry.kind === 'switch' ? fromFlag(value) : value } as ScopeOverridesPatch)}
        />
      );
  }
}

/** A setting's help, with what is in `backticks` shown as code. */
export function WithCode({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, at) =>
        at % 2 === 1 ? (
          <span key={at} className="mono">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/**
 * The model of one stage, with the models Claude offers suggested from the section's list:
 * inherited, the default here, or a model ID typed here.
 */
function StageModel({ stage, at, same }: { stage: Stage; at: EditorContext; same: (value: string) => string }) {
  const own = at.overrides.models?.[stage];
  return (
    <ValueChoice
      label={STAGE_LABELS[stage]}
      saveLabel={`Save: ${STAGE_LABELS[stage]} model, for ${at.name}`}
      inheritedText={at.top ? undefined : same(at.inherited.models[stage] ?? `the default, ${at.defaultModel}`)}
      noneText={`The default, ${at.defaultModel}`}
      valueText="A model ID"
      current={own === undefined ? { mode: INHERIT } : own === null ? { mode: 'none' } : { mode: 'value', text: own }}
      list={at.modelsListId}
      send={at.send}
      save={(value) => at.save({ models: { [stage]: value } })}
      check={(text) => (text ? null : 'Give a model ID such as claude-sonnet-5-5.')}
    />
  );
}

/**
 * Under the row of Jobs at once, whether it is open or not: how many jobs at once the machine is
 * recommended for, and a warning when the number in force is above that or the machine is too
 * small even for one job. The figures behind the recommendation are behind the row's Info button.
 */
function CapacityNotes({ jobs, capacity }: { jobs: number; capacity: MachineCapacityView }) {
  const warning = capacityWarning(jobs, capacity);
  return (
    <>
      <p className="muted row-note">{recommendationWords(capacity)}.</p>
      {warning && (
        <p role="note" aria-label="Jobs at once is more than this machine is recommended for" className="warning row-note">
          {warning}
        </p>
      )}
    </>
  );
}

/**
 * Under a stage's row, whether it is open or not: the model it runs on at this level, its
 * own, inherited or the default, is marked when it is not an exact version, whether or not
 * exact versions are required; and the review and the test stage are marked when independent
 * checking is in force at the level and they run on implement's model there.
 */
function ModelNotes({ stage, values, defaultModel }: { stage: Stage; values: ScopeValues; defaultModel: string }) {
  const { notExact, sameAsImplement } = stageWarnings(values, stage, defaultModel);
  return (
    <>
      {notExact && (
        <p role="note" aria-label={`${STAGE_LABELS[stage]} model is not an exact version`} className="warning row-note">
          {notExact}
        </p>
      )}
      {sameAsImplement && (
        <p role="note" aria-label={`${STAGE_LABELS[stage]} model is the same as Implement's`} className="warning row-note">
          {sameAsImplement}
        </p>
      )}
    </>
  );
}

const amountProblem = (text: string) => (Number.isFinite(Number(text)) && Number(text) > 0 ? null : 'Give a number of US dollars above zero.');

/** A row's name in its editor, for the boxes and lists it names: the row above already shows it. */
function RowLabel({ label }: { label: string }) {
  return <span className="sr-only">{label}</span>;
}

/** One setting chosen from a short list, saved as soon as it is chosen. */
function Choice({ label, value, options, send, onChange }: { label: string; value: string; options: [string, string][]; send: Sender; onChange: (value: string) => void }) {
  return (
    <label className="field">
      <RowLabel label={label} />
      <select value={value} {...send.gate()} onChange={(event) => onChange(event.target.value)} className="w-full">
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

type ValueMode = { mode: typeof INHERIT } | { mode: 'none' } | { mode: 'value'; text: string };

/**
 * A setting that is inherited, switched off here, or given a typed value here. The first
 * two are saved as soon as they are chosen; a typed value waits for Save. Without
 * `inheritedText`, for the whole factory, there is nothing to inherit and nothing is
 * marked "Set here".
 */
function ValueChoice({
  label,
  saveLabel,
  inheritedText,
  noneText,
  valueText,
  current,
  send,
  save,
  check,
  inputMode,
  list,
}: {
  label: string;
  /** What the Save button of a typed value is called, which says whose setting it saves. */
  saveLabel: string;
  inheritedText?: string;
  noneText: string;
  valueText: string;
  current: ValueMode;
  send: Sender;
  /** `inherit`, null for "none here", or the typed text. */
  save: (value: typeof INHERIT | null | string) => Promise<boolean>;
  /** Why the typed text cannot be saved, or null. */
  check: (text: string) => string | null;
  inputMode?: 'decimal';
  list?: string;
}) {
  const storedText = current.mode === 'value' ? current.text : '';
  const [mode, setMode] = useState(current.mode);
  const [text, setText] = useState(storedText);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setMode(current.mode);
    setText(storedText);
  }, [current.mode, storedText]);

  const choose = (next: string) => {
    setProblem(null);
    if (next === 'value') {
      setMode('value');
      return;
    }
    if (next === current.mode) {
      // Back to what is stored, after looking at the box for a typed value: there is nothing to save.
      setMode(current.mode);
      setText(storedText);
      return;
    }
    void save(next === INHERIT ? INHERIT : null).then((saved) => !saved && setMode(current.mode));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = check(text.trim());
    setProblem(found);
    if (!found) {
      void save(text.trim());
    }
  };

  return (
    <form onSubmit={submit} className="stack gap-6">
      <label className="field">
        <RowLabel label={label} />
        <select value={mode} {...send.gate()} onChange={(event) => choose(event.target.value)} className="w-full">
          {inheritedText !== undefined && <option value={INHERIT}>{inheritedText}</option>}
          <option value="none">{noneText}</option>
          <option value="value">{valueText}</option>
        </select>
      </label>
      {mode === 'value' && (
        <div className="row">
          <div className="field grow">
            <input type="text" aria-label={`${label}: ${valueText}`} inputMode={inputMode} list={list} spellCheck={false} value={text} onChange={(event) => setText(event.target.value)} className="full" />
          </div>
          <button type="submit" className="btn" aria-label={saveLabel} {...send.gate(text.trim() === storedText)}>
            Save
          </button>
        </div>
      )}
      {problem && (
        <p role="alert" className="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/**
 * A setting that is one name or one number: inherited, or what is typed into its box here, which
 * waits for Save. Without `inheritedText`, for the whole factory, there is nothing to inherit: the
 * box is always shown, with the value in force, and nothing is marked "Set here".
 */
function NameChoice({
  label,
  saveLabel,
  inheritedText,
  valueText,
  boxText,
  current,
  inputMode,
  send,
  save,
  check,
}: {
  label: string;
  /** What the Save button of the box is called, which says whose setting it saves. */
  saveLabel: string;
  inheritedText?: string;
  /** The choice of a name of its own, at a project. */
  valueText: string;
  /** The box's name, after the row's. */
  boxText: string;
  /** The name set at this level; undefined while it inherits. */
  current: string | undefined;
  /** The keyboard a phone shows for the box: digits for a number. */
  inputMode?: 'numeric';
  send: Sender;
  /** `inherit`, or the name typed. */
  save: (value: typeof INHERIT | string) => Promise<boolean>;
  /** Why the name typed cannot be saved, or null. */
  check: (text: string) => string | null;
}) {
  const top = inheritedText === undefined;
  const stored = current === undefined ? INHERIT : 'value';
  const storedText = current ?? '';
  const [mode, setMode] = useState(stored);
  const [text, setText] = useState(storedText);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setMode(stored);
    setText(storedText);
  }, [stored, storedText]);

  const choose = (next: string) => {
    setProblem(null);
    if (next === 'value') {
      setMode('value');
      return;
    }
    if (next === stored) {
      setMode(stored);
      setText(storedText);
      return;
    }
    void save(INHERIT).then((saved) => !saved && setMode(stored));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = check(text.trim());
    setProblem(found);
    if (!found) {
      void save(text.trim());
    }
  };

  return (
    <form onSubmit={submit} className="stack gap-6">
      {top ? (
        <RowLabel label={label} />
      ) : (
        <label className="field">
          <RowLabel label={label} />
          <select value={mode} {...send.gate()} onChange={(event) => choose(event.target.value)} className="w-full">
            <option value={INHERIT}>{inheritedText}</option>
            <option value="value">{valueText}</option>
          </select>
        </label>
      )}
      {(top || mode === 'value') && (
        <div className="row">
          <div className="field grow">
            <input type="text" aria-label={`${label}: ${boxText}`} inputMode={inputMode} spellCheck={false} value={text} {...send.offer()} onChange={(event) => setText(event.target.value)} className="full" />
          </div>
          <button type="submit" className="btn" aria-label={saveLabel} {...send.gate(stored === 'value' && text.trim() === storedText)}>
            Save
          </button>
        </div>
      )}
      {problem && (
        <p role="alert" className="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/**
 * A setting that is a list: inherited, empty here, or the entries typed into its box here.
 * The first two are saved as soon as they are chosen; the entries wait for Save. Without
 * `inheritedText`, for the whole factory, there is nothing to inherit and nothing is marked
 * "Set here".
 */
function ListChoice({
  label,
  saveLabel,
  inheritedText,
  noneText,
  listedText,
  boxText,
  current,
  send,
  save,
  check,
}: {
  label: string;
  /** What the Save button of the box is called, which says whose setting it saves. */
  saveLabel: string;
  inheritedText?: string;
  noneText: string;
  listedText: string;
  /** The box's name, after the row's. */
  boxText: string;
  /** The entries set at this level; undefined while it inherits. */
  current: string[] | undefined;
  send: Sender;
  /** `inherit`, or the entries, an empty list for none. */
  save: (value: typeof INHERIT | string[]) => Promise<boolean>;
  /** Why the entries typed cannot be saved, or null. */
  check: (items: string[]) => string | null;
}) {
  const stored = current === undefined ? INHERIT : current.length === 0 ? 'none' : 'listed';
  const storedText = (current ?? []).join('\n');
  const [mode, setMode] = useState(stored);
  const [text, setText] = useState(storedText);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setMode(stored);
    setText(storedText);
  }, [stored, storedText]);

  const choose = (next: string) => {
    setProblem(null);
    if (next === 'listed') {
      setMode('listed');
      return;
    }
    if (next === stored) {
      // Back to what is stored, after looking at the box: there is nothing to save.
      setMode(stored);
      setText(storedText);
      return;
    }
    void save(next === INHERIT ? INHERIT : []).then((saved) => !saved && setMode(stored));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const items = listed(text);
    const found = check(items);
    setProblem(found);
    if (!found) {
      void save(items);
    }
  };

  return (
    <form onSubmit={submit} className="stack gap-6">
      <label className="field">
        <RowLabel label={label} />
        <select value={mode} {...send.gate()} onChange={(event) => choose(event.target.value)} className="w-full">
          {inheritedText !== undefined && <option value={INHERIT}>{inheritedText}</option>}
          <option value="none">{noneText}</option>
          <option value="listed">{listedText}</option>
        </select>
      </label>
      {mode === 'listed' && (
        <>
          <textarea
            aria-label={`${label}: ${boxText}`}
            className="code box"
            rows={Math.max(3, listed(text).length + 1)}
            spellCheck={false}
            value={text}
            {...send.offer()}
            onChange={(event) => setText(event.target.value)}
          />
          <div>
            <button type="submit" className="btn" aria-label={saveLabel} {...send.gate(stored === 'listed' && text.trim() === storedText)}>
              Save
            </button>
          </div>
        </>
      )}
      {problem && (
        <p role="alert" className="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/** The people listed in a box, one per line or separated by commas. */
const listed = (text: string) =>
  text
    .split(/[\n,]/)
    .map((user) => user.trim())
    .filter(Boolean);

/** The box of the people who may start jobs. */
function PeopleBox({ text, setText, send }: { text: string; setText: (text: string) => void; send: Sender }) {
  return (
    <label className="field">
      Azure DevOps sign-in addresses, one per line
      <textarea className="code box" rows={Math.max(3, listed(text).length + 1)} spellCheck={false} placeholder="person@example.com" value={text} {...send.offer()} onChange={(event) => setText(event.target.value)} />
    </label>
  );
}

function WhoMayStart({ above, inherited, overrides, send, save }: { above: string; inherited: ScopeValues; overrides: ScopeOverrides; send: Sender; save: Save }) {
  const stored = overrides.allowAnyone === true ? 'anyone' : overrides.allowAnyone === false || overrides.allowedUsers !== undefined ? 'listed' : INHERIT;
  const storedUsers = (overrides.allowedUsers ?? []).join('\n');
  const [mode, setMode] = useState(stored);
  const [text, setText] = useState(storedUsers);
  useEffect(() => {
    setMode(stored);
    setText(storedUsers);
  }, [stored, storedUsers]);

  const choose = (next: string) => {
    if (next === 'listed') {
      setMode('listed');
      return;
    }
    if (next === stored) {
      // Back to what is stored, after looking at the box for a list: there is nothing to save.
      setMode(stored);
      setText(storedUsers);
      return;
    }
    void save(next === INHERIT ? { allowAnyone: INHERIT, allowedUsers: INHERIT } : { allowAnyone: true, allowedUsers: INHERIT }).then((saved) => !saved && setMode(stored));
  };
  const users = listed(text);
  const people = (count: number) => plural(count, 'person', 'people');

  return (
    <form
      className="stack gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void save({ allowAnyone: false, allowedUsers: users });
      }}
    >
      <label className="field">
        <RowLabel label="Whose tags start a job" />
        <select value={mode} {...send.gate()} onChange={(event) => choose(event.target.value)} className="w-full">
          <option value={INHERIT}>
            Same as {above}: {inherited.allowAnyone ? 'anyone in the organization' : `${people(inherited.allowedUsers.length)} listed`}
          </option>
          <option value="listed">Only the people listed here</option>
          <option value="anyone">Anyone in the organization</option>
        </select>
      </label>
      {mode === 'listed' && (
        <>
          <PeopleBox text={text} setText={setText} send={send} />
          <p className="muted">This list is used instead of the one from {above}, not as well as it. {users.length === 0 ? 'With nobody listed, no tag starts a job here.' : ''}</p>
          <div>
            <button type="submit" className="btn" {...send.gate(stored === 'listed' && text.trim() === storedUsers)}>
              Save list
            </button>
          </div>
        </>
      )}
    </form>
  );
}

/**
 * Who may start jobs for the whole factory. Its two settings are kept apart, as they are
 * stored: whether anyone may, saved as soon as it is chosen, and the list of people, which
 * is kept while anyone may and applies again when only the people listed may.
 */
function FactoryWhoMayStart({ values, send, save }: { values: ScopeOverrides; send: Sender; save: Save }) {
  const anyone = values.allowAnyone === true;
  const storedUsers = (values.allowedUsers ?? []).join('\n');
  const [text, setText] = useState(storedUsers);
  useEffect(() => setText(storedUsers), [storedUsers]);

  return (
    <form
      className="stack gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void save({ allowedUsers: listed(text) });
      }}
    >
      <label className="field">
        <RowLabel label="Whose tags start a job" />
        <select value={anyone ? 'anyone' : 'listed'} {...send.gate()} onChange={(event) => void save({ allowAnyone: event.target.value === 'anyone' })} className="w-full">
          <option value="listed">Only the people listed</option>
          <option value="anyone">Anyone in the organization</option>
        </select>
      </label>
      <p className="muted">
        {anyone
          ? 'A tag added by anyone in the organization starts a job. The list below is kept, and applies again when you choose "Only the people listed".'
          : 'Only tags added by the people listed start a job. Tags from anyone else are refused with a comment.'}
      </p>
      <PeopleBox text={text} setText={setText} send={send} />
      {!anyone && storedUsers === '' && <p className="muted">Nobody yet, so no tag starts a job.</p>}
      <div>
        <button type="submit" className="btn" aria-label="Save the list of people who may start jobs" {...send.gate(text.trim() === storedUsers)}>
          Save list
        </button>
      </div>
    </form>
  );
}
