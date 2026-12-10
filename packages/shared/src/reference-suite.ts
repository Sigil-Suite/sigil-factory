// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The reference suite's jobs, as the server and the dashboard both tell them apart from real
 * work: a job is the suite's when it carries the ID of a run of the suite, which the factory
 * gives it when it is created for a work item the suite created. The Jobs list leaves them
 * out unless asked, and the spend of the "today" cards and of Analytics counts them apart;
 * the daily cost cap counts them with everything else, because they cost real money.
 */

/** True for a job of a run of the reference suite. */
export const isReferenceSuiteJob = (job: { referenceRunId: string | null | undefined }): boolean => typeof job.referenceRunId === 'string' && job.referenceRunId !== '';

/** The query parameter of the Jobs list, in the API and in the dashboard's address, that shows the suite's jobs, and its one value. */
export const SUITE_JOBS_PARAM = 'suite';
export const SUITE_JOBS_SHOWN = 'shown';

/** Whether a value of `SUITE_JOBS_PARAM` asks for the suite's jobs. Anything else, or nothing, leaves them out. */
export const suiteJobsShown = (value: string | null | undefined): boolean => value === SUITE_JOBS_SHOWN;

/** The dashboard's address of a run of the reference suite, on the Validation screen. */
export const referenceRunHref = (runId: string): string => `#/validation/${encodeURIComponent(runId)}`;

/** The kinds of work item the reference suite creates: a story, as the project's process calls one, and a bug. */
export const REFERENCE_WORK_ITEM_KINDS = ['requirement', 'bug'] as const;
export type ReferenceWorkItemKind = (typeof REFERENCE_WORK_ITEM_KINDS)[number];

/**
 * A field the reference suite sets on a work item it creates, besides its own: one the
 * organization's process requires, such as a custom field on Bug. The field is named by its
 * reference name, such as `Custom.Team`, and the value is written as Azure DevOps takes a
 * field's value in a JSON patch, as text.
 */
export interface ReferenceFieldValue {
  field: string;
  value: string;
}

/** The fields a run sets on each kind of work item it creates. */
export type ReferenceFields = Record<ReferenceWorkItemKind, ReferenceFieldValue[]>;

export const noReferenceFields = (): ReferenceFields => ({ requirement: [], bug: [] });

/** The fields the suite writes itself, which a run cannot set. */
export const SUITE_OWN_FIELDS: readonly string[] = ['System.Title', 'System.Description', 'System.Tags', 'Microsoft.VSTS.TCM.ReproSteps'];

/** The most fields a run may set on one kind of work item, and the longest value of one. */
export const MAX_REFERENCE_FIELDS = 20;
export const MAX_REFERENCE_FIELD_VALUE = 1_000;

/** What each kind is called, in a sentence and on the command line. */
export const REFERENCE_KIND_WORDS: Record<ReferenceWorkItemKind, { noun: string; flag: string }> = {
  requirement: { noun: 'story', flag: '--requirement-field' },
  bug: { noun: 'bug', flag: '--bug-field' },
};

/**
 * A field's reference name: parts of letters, digits and underscores joined by dots, at least
 * two of them, the last of which may end in `#`, as a field an organization made for a number
 * can (bug 755). It goes to Azure DevOps in a request's body, never in its address.
 */
const REFERENCE_NAME = /^[A-Za-z_][\w-]*(\.[\w-]+)+#?$/;

/** Why the field value cannot be set, as a sentence, or null when it can. */
export function referenceFieldProblem({ field, value }: ReferenceFieldValue): string | null {
  if (!REFERENCE_NAME.test(field) || field.length > 128) {
    return `"${field}" is not a field's reference name: give it as Azure DevOps names it, such as Custom.Team or Microsoft.VSTS.Common.Severity.`;
  }
  if (SUITE_OWN_FIELDS.some((own) => own.toLowerCase() === field.toLowerCase())) {
    return `${field} is set by the suite itself, so a run cannot set it.`;
  }
  if (value.trim() === '') {
    return `${field} needs a value.`;
  }
  return value.length > MAX_REFERENCE_FIELD_VALUE ? `The value of ${field} is longer than ${MAX_REFERENCE_FIELD_VALUE.toLocaleString('en-US')} characters.` : null;
}

/** `<field>=<value>`, as the command line and the dashboard take one, the spaces around each part left out. */
export function parseReferenceField(text: string): { ok: true; value: ReferenceFieldValue } | { ok: false; problem: string } {
  const at = text.indexOf('=');
  if (at < 0) {
    return { ok: false, problem: `"${text.trim()}" is not <field>=<value>, such as Custom.Team=Platform.` };
  }
  const value = { field: text.slice(0, at).trim(), value: text.slice(at + 1).trim() };
  const problem = referenceFieldProblem(value);
  return problem ? { ok: false, problem } : { ok: true, value };
}

/** A kind's fields, each checked, with no field twice and at most `MAX_REFERENCE_FIELDS`. */
export function referenceFieldsProblem(kind: ReferenceWorkItemKind, values: readonly ReferenceFieldValue[]): string | null {
  const noun = REFERENCE_KIND_WORDS[kind].noun;
  if (values.length > MAX_REFERENCE_FIELDS) {
    return `A run sets at most ${MAX_REFERENCE_FIELDS} fields on each ${noun}.`;
  }
  const seen = new Set<string>();
  for (const value of values) {
    const problem = referenceFieldProblem(value);
    if (problem) {
      return problem;
    }
    if (seen.has(value.field.toLowerCase())) {
      return `${value.field} is given twice for the ${noun}.`;
    }
    seen.add(value.field.toLowerCase());
  }
  return null;
}

/** The lines of the dashboard's box, one `<field>=<value>` a line, blank lines left out; or the first problem. */
export function parseReferenceFieldLines(kind: ReferenceWorkItemKind, text: string): { ok: true; values: ReferenceFieldValue[] } | { ok: false; problem: string } {
  const values: ReferenceFieldValue[] = [];
  for (const line of text.split(/\r?\n/).filter((each) => each.trim() !== '')) {
    const parsed = parseReferenceField(line);
    if (!parsed.ok) {
      return parsed;
    }
    values.push(parsed.value);
  }
  const problem = referenceFieldsProblem(kind, values);
  return problem ? { ok: false, problem } : { ok: true, values };
}

/**
 * The fields of a request to the API, as `ReferenceSuiteStart.fields` carries them: each kind
 * a list of `{ field, value }`, either left out. A request with anything else is refused.
 */
export function readReferenceFields(asked: unknown): { ok: true; fields: ReferenceFields } | { ok: false; problem: string } {
  const fields = noReferenceFields();
  if (asked === undefined || asked === null) {
    return { ok: true, fields };
  }
  if (typeof asked !== 'object' || Array.isArray(asked)) {
    return { ok: false, problem: 'The fields are a list of { field, value } for each of requirement and bug.' };
  }
  for (const [kind, list] of Object.entries(asked)) {
    if (!(REFERENCE_WORK_ITEM_KINDS as readonly string[]).includes(kind)) {
      return { ok: false, problem: `"${kind}" is not a kind of work item the suite creates: give requirement or bug.` };
    }
    if (!Array.isArray(list) || !list.every((each) => each && typeof each === 'object' && typeof each.field === 'string' && typeof each.value === 'string')) {
      return { ok: false, problem: 'The fields are a list of { field, value } for each of requirement and bug.' };
    }
    const values = list.map((each: ReferenceFieldValue) => ({ field: each.field.trim(), value: each.value.trim() }));
    const problem = referenceFieldsProblem(kind as ReferenceWorkItemKind, values);
    if (problem) {
      return { ok: false, problem };
    }
    fields[kind as ReferenceWorkItemKind] = values;
  }
  return { ok: true, fields };
}

/** The fields as the dashboard's box shows them, one `<field>=<value>` a line. */
export const referenceFieldLines = (values: readonly ReferenceFieldValue[]): string => values.map((each) => `${each.field}=${each.value}`).join('\n');
