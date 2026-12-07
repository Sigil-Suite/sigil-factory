// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { anchor, REFERENCE_END, REFERENCE_START, settingsReference, withReference } from './settings-reference.js';
import { commandUsage, simpleSettings } from './settings-registry.js';

describe('the settings reference', () => {
  const reference = settingsReference();

  it('is written between its marks, and says it is not edited by hand', () => {
    expect(reference.startsWith(`${REFERENCE_START}\n`)).toBe(true);
    expect(reference.endsWith(REFERENCE_END)).toBe(true);
    expect(reference).toContain('do not edit it by hand');
  });

  it.each(simpleSettings())('lists %s with its key, label, levels, kind, default, admin command, password and storage', (key, entry) => {
    const section = reference.slice(reference.indexOf(`### ${entry.label}\n`));
    expect(section).toContain(`\`${key}\`. `);
    expect(reference).toContain(`| [${entry.label}](#${anchor(entry.label)}) | \`${key}\` |`);
    expect(section).toContain(entry.factoryOnly ? '- **Levels:** the whole factory only' : entry.noRepo ? '- **Levels:** the whole factory and a project,' : '- **Levels:** the whole factory, a project and a repo');
    expect(section).toContain(`\`factory ${commandUsage(entry)}\``);
    expect(section).toContain(entry.factoryOnly ? `\`factory override - - ${entry.command} <` : entry.noRepo ? `\`factory override <project> - ${entry.command} <` : `\`factory override <project> <repo|-> ${entry.command} <`);
    expect(section).toContain(`- **Stored as:** \`${entry.stored}\`.`);
    expect(section).toContain(`\`${entry.audit.action}\` for the whole factory`);
    expect(section).toMatch(/- \*\*Password asked again:\*\* (never|when the whole factory is switched (on|off);|when it is switched (on|off)\.|any change, at the whole factory and at a project or a repo)/);
    expect(section).toContain(`"${entry.label}"`);
  });

  it('says what each kind takes and defaults to, and who is asked for the password', () => {
    expect(reference).toContain('- **Takes:** On or off: `true` or `false`');
    expect(reference).toContain('- **Takes:** One of `off`, `optional`, `required`');
    expect(reference).toContain('- **Takes:** A number of US dollars above zero, or `null` for none');
    expect(reference).toContain('| [Plan approval override](#plan-approval-override) | `planApproval` | on or off | on | `plan-approval-override` | yes |');
    expect(reference).toContain('| [Draft or ready pull request](#draft-or-ready-pull-request) | `prOpenAs` | `draft`, `ready` | `draft` | `pr-open-as` | no |');
    expect(reference).toContain('| [Most one job may cost](#most-one-job-may-cost) | `maxCostPerJobUsd` | US dollars, or none | none | `max-cost-per-job` | no |');
    expect(reference).toContain('when the whole factory is switched off; at a project or a repo, any change, "inherit" included');
    expect(reference).toContain('(also `plan-approval`)');
    expect(reference).toContain('"Most all jobs may cost per day" (with the time zone its days are counted in); at a project or a repo "Most its jobs may cost per day", under Spending limits');
    expect(reference).toContain('`settings.limits` for the whole factory, with the target `limits` and the detail `{ maxCostPerJobUsd }`, one entry with `dailyCostCapUsd` when they change together');
    expect(reference).toContain('with the target `plan tasks on` or `plan tasks off` and the detail `{ enabled }`');
    expect(reference).toContain("| [Hosts the agent's commands may reach](#hosts-the-agents-commands-may-reach) | `allowedHosts` | host names, or none | `registry.npmjs.org`, ");
    expect(reference).toContain('- **Takes:** A list of host names, in lower case and each once');
    expect(reference).toContain('- **Password asked again:** any change, at the whole factory and at a project or a repo, "inherit" included.');
    expect(reference).toContain('| [Agents on a machine with no sandbox](#agents-on-a-machine-with-no-sandbox) | `allowUnsandboxedAgents` | on or off | off | `allow-unsandboxed-agents` | yes |');
    expect(reference).toContain("- **Levels:** the whole factory only; a project and a repo have the factory's.");
    expect(reference).toContain('`factory override - - allow-unsandboxed-agents <on|off>`; a project or a repo cannot set it');
    expect(reference).toContain("- **Levels:** the whole factory and a project, the more specific winning; a repo has its project's, since a project's process decides it.");
    expect(reference).toContain('`factory override <project> - plan-work-item-type <name|inherit>` for a project, or "- -" for the whole factory; a repo cannot set it');
    expect(reference).toContain('- **Takes:** The name of a work item type, without the spaces around it; at a project also `"inherit"`.');
    expect(reference).toContain("| [Work item type of a plan](#work-item-type-of-a-plan) | `planWorkItemType` | a work item type's name | `Plan` | `plan-work-item-type` | no |");
  });

  it("gives a heading's anchor as a Markdown page does", () => {
    expect(anchor("Work item's owner as pull request reviewer")).toBe('work-items-owner-as-pull-request-reviewer');
  });

  it('replaces only what is between the marks, and refuses a page without them', () => {
    const page = `# Settings\n\nBefore.\n\n${REFERENCE_START}\nold\n${REFERENCE_END}\n\nAfter.\n`;
    expect(withReference(page, `${REFERENCE_START}\nnew\n${REFERENCE_END}`)).toBe(`# Settings\n\nBefore.\n\n${REFERENCE_START}\nnew\n${REFERENCE_END}\n\nAfter.\n`);
    expect(withReference('# Settings\n', reference)).toBeNull();
    expect(withReference(`${REFERENCE_END}\n${REFERENCE_START}`, reference)).toBeNull();
  });
});
