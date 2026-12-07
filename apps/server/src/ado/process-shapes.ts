// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * What Azure DevOps reports about the fields and types of several processes, as the gateway's
 * tests, the two fakes of Azure DevOps and their contract are given them: the stock Basic,
 * Agile, Scrum and CMMI processes, and inherited ones with custom types, custom fields and
 * custom states. Each is as `GET wit/fields` and `GET wit/workitemtypes/{type}` answer, cut to
 * what reading a related work item and setting a work item's State use. For tests only: left
 * out of coverage, as the fakes are.
 */

/** A field as `GET wit/fields` lists it. */
export interface FieldDefinition {
  referenceName: string;
  name: string;
  type: string;
  readOnly?: boolean;
  isIdentity?: boolean;
}

/** A type as `GET wit/workitemtypes/{type}` gives it. */
export interface TypeDefinition {
  name: string;
  fields: { referenceName: string; name: string }[];
  states: { name: string; category: string }[];
}

const field = (referenceName: string, name: string, type: string, more: Partial<FieldDefinition> = {}): FieldDefinition => ({ referenceName, name, type, ...more });

/** The organization's fields: Azure DevOps's own, and the inherited processes' custom ones. */
export const FIELD_DEFINITIONS: FieldDefinition[] = [
  field('System.Id', 'ID', 'integer', { readOnly: true }),
  field('System.Title', 'Title', 'string'),
  field('System.State', 'State', 'string'),
  field('System.WorkItemType', 'Work Item Type', 'string', { readOnly: true }),
  field('System.AssignedTo', 'Assigned To', 'identity', { isIdentity: true }),
  field('System.Description', 'Description', 'html'),
  field('System.History', 'History', 'history'),
  field('Microsoft.VSTS.Common.AcceptanceCriteria', 'Acceptance Criteria', 'html'),
  field('Microsoft.VSTS.Common.Priority', 'Priority', 'integer'),
  field('Microsoft.VSTS.Common.ValueArea', 'Value Area', 'string'),
  field('Microsoft.VSTS.TCM.ReproSteps', 'Repro Steps', 'html'),
  field('Microsoft.VSTS.TCM.SystemInfo', 'System Info', 'html'),
  field('Microsoft.VSTS.TCM.Steps', 'Steps', 'html'),
  field('Microsoft.VSTS.CMMI.ImpactAssessmentHtml', 'Impact Assessment', 'html'),
  field('Microsoft.VSTS.CMMI.RequirementType', 'Requirement Type', 'string'),
  field('WEF_4E8F60D14EC0432199E922915748998F_Kanban.Column', 'Board Column', 'string', { readOnly: true }),
  // Sigil's Requirement type.
  field('Custom.RequirementID', 'Requirement ID', 'string'),
  field('Custom.RequirementSource', 'Source', 'string'),
  field('Custom.IntroducedIn', 'Introduced In', 'string'),
  field('Custom.RetiredIn', 'Retired In', 'string'),
  // Another inherited process's Spec and Regulatory Requirement types.
  field('Custom.Rationale', 'Rationale', 'html'),
  field('Custom.VerificationNotes', 'Verification Notes', 'plainText'),
  field('Custom.Clause', 'Clause', 'picklistString'),
  field('Custom.Verified', 'Verified', 'boolean'),
  field('Custom.Approver', 'Approver', 'identity', { isIdentity: true }),
];

const type = (name: string, fields: string[], states: [string, string][]): TypeDefinition => ({
  name,
  fields: fields.map((referenceName) => ({ referenceName, name: FIELD_DEFINITIONS.find((each) => each.referenceName === referenceName)?.name ?? referenceName })),
  states: states.map(([state, category]) => ({ name: state, category })),
});

const COMMON = ['System.Id', 'System.Title', 'System.State', 'System.WorkItemType', 'System.AssignedTo', 'System.History'];
/**
 * The States of a User Story and a Feature of the Agile process, as a project read them on
 * 5 Dec 2026: their Resolved is in the InProgress category, not in Resolved. An Epic is given
 * the same, which was not read live.
 */
const AGILE_STATES: [string, string][] = [
  ['New', 'Proposed'],
  ['Active', 'InProgress'],
  ['Resolved', 'InProgress'],
  ['Closed', 'Completed'],
  ['Removed', 'Removed'],
];
/** An Agile Bug's States, read the same day: only a Bug's Resolved is in the Resolved category, and a Bug has no Removed. */
const AGILE_BUG_STATES: [string, string][] = [
  ['New', 'Proposed'],
  ['Active', 'InProgress'],
  ['Resolved', 'Resolved'],
  ['Closed', 'Completed'],
];

/** Each process's types, by process. */
export const PROCESS_TYPES = {
  /** Basic: an Issue has a Description and no Acceptance Criteria. */
  basic: [type('Issue', [...COMMON, 'System.Description', 'Microsoft.VSTS.Common.Priority'], [['To Do', 'Proposed'], ['Doing', 'InProgress'], ['Done', 'Completed']])],
  agile: [
    type('User Story', [...COMMON, 'System.Description', 'Microsoft.VSTS.Common.AcceptanceCriteria', 'Microsoft.VSTS.Common.Priority', 'Microsoft.VSTS.Common.ValueArea'], AGILE_STATES),
    type('Bug', [...COMMON, 'Microsoft.VSTS.TCM.ReproSteps', 'Microsoft.VSTS.TCM.SystemInfo', 'Microsoft.VSTS.Common.AcceptanceCriteria'], AGILE_BUG_STATES),
    type('Test Case', [...COMMON, 'Microsoft.VSTS.TCM.Steps', 'System.Description'], [['Design', 'Proposed'], ['Ready', 'InProgress'], ['Closed', 'Completed']]),
    type('Epic', [...COMMON, 'System.Description', 'Microsoft.VSTS.Common.Priority', 'Microsoft.VSTS.Common.ValueArea'], AGILE_STATES),
    type('Feature', [...COMMON, 'System.Description', 'Microsoft.VSTS.Common.Priority', 'Microsoft.VSTS.Common.ValueArea'], AGILE_STATES),
    /** A Task has no Resolved state. */
    type('Task', [...COMMON, 'System.Description', 'Microsoft.VSTS.Common.Priority'], AGILE_STATES.filter(([state]) => state !== 'Resolved')),
  ],
  scrum: [type('Product Backlog Item', [...COMMON, 'System.Description', 'Microsoft.VSTS.Common.AcceptanceCriteria'], [['New', 'Proposed'], ['Approved', 'Proposed'], ['Committed', 'InProgress'], ['Done', 'Completed'], ['Removed', 'Removed']])],
  /** CMMI: its Requirement has an Impact Assessment besides, and a Requirement Type. */
  cmmi: [
    type(
      'Requirement',
      [...COMMON, 'System.Description', 'Microsoft.VSTS.CMMI.ImpactAssessmentHtml', 'Microsoft.VSTS.Common.AcceptanceCriteria', 'Microsoft.VSTS.CMMI.RequirementType'],
      [['Proposed', 'Proposed'], ['Active', 'InProgress'], ['Resolved', 'Resolved'], ['Closed', 'Completed']],
    ),
  ],
  /** Sigil's inherited Agile: a custom Requirement type, with custom fields and states. */
  sigil: [
    type(
      'Requirement',
      [...COMMON, 'System.Description', 'Microsoft.VSTS.Common.AcceptanceCriteria', 'Custom.RequirementID', 'Custom.RequirementSource', 'Custom.IntroducedIn', 'Custom.RetiredIn'],
      [['Draft', 'Proposed'], ['Agreed', 'InProgress'], ['Deferred', 'InProgress'], ['Superseded', 'Completed']],
    ),
  ],
  /** Another inherited process: a Spec type its administrator names a requirement, and a Regulatory Requirement the default matches. */
  custom: [
    type('Spec', [...COMMON, 'Custom.Rationale', 'System.Description', 'Custom.VerificationNotes', 'Custom.Clause', 'Custom.Verified', 'Custom.Approver'], [['Open', 'Proposed'], ['Signed Off', 'Completed'], ['Withdrawn', 'Removed']]),
    type('Regulatory Requirement', [...COMMON, 'Custom.Clause', 'System.Description', 'Custom.Rationale'], [['Draft', 'Proposed'], ['In Force', 'InProgress'], ['Repealed', 'Completed']]),
  ],
} satisfies Record<string, TypeDefinition[]>;

/**
 * The types the fakes of Azure DevOps know, each name once: Sigil's process first, whose
 * Requirement is kept over CMMI's, then the stock processes and the other inherited one.
 */
export const ALL_TYPES: TypeDefinition[] = [PROCESS_TYPES.sigil, PROCESS_TYPES.agile, PROCESS_TYPES.basic, PROCESS_TYPES.scrum, PROCESS_TYPES.custom, PROCESS_TYPES.cmmi]
  .flat()
  .filter((each, at, all) => all.findIndex((other) => other.name === each.name) === at);

/** `GET wit/fields`'s answer. */
export const fieldsAnswer = () => ({ count: FIELD_DEFINITIONS.length, value: FIELD_DEFINITIONS });

/** `GET wit/workitemtypes/{type}`'s answer for a type of one of the processes, or undefined. */
export const typeAnswer = (types: readonly TypeDefinition[], name: string) => types.find((each) => each.name.toLowerCase() === name.toLowerCase());

/** The States of the Plan type the factory adds to a process (`ado/plan-type.ts`), which is not among the types above. */
const PLAN_STATES = ['Draft', 'Approved', 'Superseded'];

/**
 * The States a fake of Azure DevOps takes for a work item of a type: the type's own where it is
 * one of the processes' above, a Plan's, and Agile's for any other. A change to a State not
 * among them is refused, as the real service refuses one the type does not have.
 */
export const statesTaken = (typeName: string): string[] =>
  typeAnswer(ALL_TYPES, typeName)?.states.map((state) => state.name) ?? (typeName.toLowerCase() === 'plan' ? PLAN_STATES : AGILE_STATES.map(([state]) => state));

/** What Azure DevOps answers a change to a State the work item's type does not have, with the status 400. */
export const stateRefusal = (state: string, typeName: string) => `TF401320: Rule Error for field State. Error code: Required, InvalidListValue. The value ${state} is not a state of ${typeName}.`;
