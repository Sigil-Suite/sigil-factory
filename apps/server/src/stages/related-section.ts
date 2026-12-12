// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { RelatedNotRead, RelatedWorkItem, WorkItemContext } from '../orchestrator/ports.js';

/** How much of one related work item's text, all its fields together, a stage is given. */
export const RELATED_ITEM_CAP = 4_000;
/** How much of the related work items' text, all of them together, a stage is given. */
export const RELATED_TOTAL_CAP = 24_000;
/** Less room than this left for an item, and it is not given at all, rather than given as a stub. */
const LEAST_WORTH_GIVING = 300;

/** The sections of a stage's task about the work item's links, each null when it has nothing to say. */
export interface RelatedSections {
  /** **Requirements this work item must satisfy**: the related items whose type is a requirement's. */
  requirements: string | null;
  /** **Related work items**: the other related items read whole, as background. */
  related: string | null;
  /** The body of **Linked work items**: every link, one line each, saying what became of it. */
  links: string;
}

/**
 * The related work items as a stage's task gives them: requirements in a section of their own,
 * as something the change must satisfy, then the rest as background, each with its link, its
 * state and its category, its attributes and its text. Requirements claim the room first: each
 * item is cut to `itemCap` characters, and all of them to `totalCap`; an item with too little
 * room left is not given, and its link says so. The work item's own Description and Acceptance
 * criteria decide where a related item disagrees with them.
 */
export function relatedSections(context: Pick<WorkItemContext, 'links' | 'related' | 'relatedNotRead'>, itemCap: number = RELATED_ITEM_CAP, totalCap: number = RELATED_TOTAL_CAP): RelatedSections {
  const given = new Map<number, 'requirement' | 'background'>();
  const crowdedOut: number[] = [];
  const rendered: { item: RelatedWorkItem; body: string }[] = [];
  let left = totalCap;
  for (const item of [...(context.related ?? [])].sort((a, b) => Number(b.requirement) - Number(a.requirement))) {
    const room = Math.min(itemCap, left);
    const length = item.fields.reduce((sum, field) => sum + field.text.trim().length, 0);
    if (room < Math.min(length, LEAST_WORTH_GIVING)) {
      crowdedOut.push(item.id);
      continue;
    }
    const { body, used } = itemBody(item, room);
    left -= used;
    given.set(item.id, item.requirement ? 'requirement' : 'background');
    rendered.push({ item, body });
  }
  const requirements = rendered.filter(({ item }) => item.requirement).map(({ body }) => body);
  const background = rendered.filter(({ item }) => !item.requirement).map(({ body }) => body);
  const notRead = new Map<number, RelatedNotRead['reason']>((context.relatedNotRead ?? []).map((each) => [each.id, each.reason]));
  for (const id of crowdedOut) {
    notRead.set(id, 'limit');
  }
  return {
    requirements:
      requirements.length === 0
        ? null
        : [
            '## Requirements this work item must satisfy',
            "Work items linked to this one whose type makes them requirements. The change must satisfy each one that is still in force; one whose state or fields say it is retired, superseded or deferred is background only. Where a requirement disagrees with this work item's own Description or Acceptance criteria, those decide what to build: say where they disagree in your answer.",
            '',
            requirements.join('\n\n'),
          ].join('\n'),
    related:
      background.length === 0
        ? null
        : [
            '## Related work items',
            "Background for this work item: other work items it links to, read whole. Where one disagrees with this work item's own Description or Acceptance criteria, those decide what to build.",
            '',
            background.join('\n\n'),
          ].join('\n'),
    links: context.links.map((link) => `${`- ${link.relation}: #${link.id} [${link.type}, ${link.state}] ${link.title}`.trimEnd()}${note(given.get(link.id), notRead.get(link.id))}`).join('\n'),
  };
}

/** What a link's line says became of it: given above, or why it was not. Nothing for a link that is never read, such as the parent's. */
function note(given: 'requirement' | 'background' | undefined, notRead: RelatedNotRead['reason'] | undefined): string {
  if (given) {
    return given === 'requirement' ? ' (given above, as a requirement)' : ' (given above)';
  }
  switch (notRead) {
    case 'unreadable':
      return ' (could not be read)';
    case 'limit':
      return ' (not read whole: over the limit)';
    case 'removed':
      return ' (not read whole: removed)';
    default:
      return '';
  }
}

/**
 * One item's part of its section, its fields cut to `room` characters together, and how many
 * characters of text it gave. The discovery tools give a work item they read the same way
 * (`get_work_item`), with no link to name: an empty `relation` leaves its line out.
 */
export function itemBody(item: Omit<RelatedWorkItem, 'requirement'>, room: number): { body: string; used: number } {
  const texts = item.fields.map((field) => field.text.trim());
  const shown = fairShares(
    texts.map((text) => text.length),
    room,
  );
  const cut = shown.some((length, at) => length < texts[at]!.length);
  const state = item.stateCategory ? `${item.state} (${item.stateCategory})` : item.state;
  return {
    used: shown.reduce((sum, length) => sum + length, 0),
    body: [
      `### #${item.id} [${item.type}, ${state}] ${item.title}`,
      ...(item.relation ? [`Link: ${item.relation}`] : []),
      ...item.attributes.map((attribute) => `${attribute.name}: ${attribute.value}`),
      ...item.fields.map((field, at) => `\n#### ${field.name}\n${shorten(texts[at]!, shown[at]!)}`),
      ...(item.fields.length === 0 ? ['\n(No text.)'] : []),
      ...(cut ? ['', `(Its text is cut to ${room.toLocaleString('en-US')} characters; the rest is on work item #${item.id}.)`] : []),
    ].join('\n'),
  };
}

/**
 * How many characters of each text fit in `cap` together: all of each when they fit, and
 * otherwise an equal share each, a text shorter than its share keeping all of itself and the
 * room it leaves going to the others. No text crowds another out.
 */
export function fairShares(lengths: readonly number[], cap: number): number[] {
  const shown = lengths.map(() => 0);
  let open = lengths.map((_, at) => at).filter((at) => lengths[at]! > 0);
  let left = Math.max(0, cap);
  while (open.length > 0 && left > 0) {
    const share = Math.floor(left / open.length);
    const short = open.filter((at) => lengths[at]! - shown[at]! <= share);
    if (short.length === 0) {
      // Every text is longer than its share: each gets the share, and the first ones what does not divide.
      open.forEach((at, index) => (shown[at]! += share + (index < left - share * open.length ? 1 : 0)));
      return shown;
    }
    for (const at of short) {
      left -= lengths[at]! - shown[at]!;
      shown[at] = lengths[at]!;
    }
    open = open.filter((at) => !short.includes(at));
  }
  return shown;
}

/** The text cut to `length` characters, marked with an ellipsis where it was cut. */
function shorten(text: string, length: number): string {
  return length >= text.length ? text : `${text.slice(0, length).trimEnd()}…`;
}
