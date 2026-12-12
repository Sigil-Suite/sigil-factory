// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { AdoCredentialChoice } from '@sigil-factory/shared';
import { isAdoCredentialChoice } from '../credentials/choices.js';

/** The command line of the live checks, read without touching anything. */

export interface Options {
  project?: string;
  repo?: string;
  /** One part alone: `reader` is the stored reader credential's Azure DevOps checks, with nothing else. */
  only?: 'azure-devops' | 'reader' | 'claude' | 'chat';
  /** The Azure DevOps credential the suite runs with; the one the factory is set to use when not given. */
  adoCredential?: AdoCredentialChoice;
  /** The email address in Slack of the person the direct message check writes to; the check is skipped without it. */
  slackDm?: string;
  yes: boolean;
}

/** Reads the arguments, or says what is wrong with them. */
export function parseArguments(argv: string[]): Options | { problem: string } {
  const options: Options = { yes: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === '--yes') {
      options.yes = true;
    } else if (argument === '--project' || argument === '--repo' || argument === '--only' || argument === '--ado-credential' || argument === '--slack-dm') {
      const value = argv[(index += 1)];
      if (!value) {
        return { problem: `${argument} needs a value.` };
      }
      if (argument === '--only') {
        if (value !== 'azure-devops' && value !== 'reader' && value !== 'claude' && value !== 'chat') {
          return { problem: '--only takes azure-devops, reader, claude or chat.' };
        }
        options.only = value;
      } else if (argument === '--ado-credential') {
        if (!isAdoCredentialChoice(value)) {
          return { problem: '--ado-credential takes pat or service-principal.' };
        }
        options.adoCredential = value;
      } else if (argument === '--slack-dm') {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
          return { problem: '--slack-dm takes the email address of someone in the Slack workspace.' };
        }
        options.slackDm = value;
      } else {
        options[argument === '--project' ? 'project' : 'repo'] = value;
      }
    } else {
      return { problem: `Unknown option: ${argument}` };
    }
  }
  const needsTarget = options.only === undefined || options.only === 'azure-devops' || options.only === 'reader';
  if (needsTarget && (!options.project || !options.repo)) {
    return { problem: 'Give the project and the repo the Azure DevOps checks may use: --project <project> --repo <repo>.' };
  }
  return options;
}
