// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * What a job's record keeps of the plugins its repo's settings declare (the `plugins` event):
 * each one it was given, from where and at which commit, and each one it was not, with why.
 */

/** Why a declared plugin was not given to the job. */
export type NotLoadedCode =
  /** Its marketplace or its own source is of a kind, a protocol or a host the factory does not fetch from, or is not declared. */
  | 'source-not-allowed'
  /** Its marketplace or its repo could not be cloned, or does not have the branch or commit named. */
  | 'clone-failed'
  /** Its marketplace has no marketplace.json the factory can read. */
  | 'marketplace-unreadable'
  /** Its marketplace lists no plugin of its name. */
  | 'not-in-marketplace'
  /** Its folder is not there, or its manifest cannot be read or conflicts with its entry. */
  | 'plugin-unreadable';

export interface LoadedPlugin {
  /** `name@marketplace`, as the repo's settings name it. */
  plugin: string;
  /** The repo its files came from, without any user name, and the commit they were taken at. */
  from: string;
  commit: string;
  /** The folder of that repo the plugin is, when it is not the repo's root. */
  path?: string;
  /**
   * What the job's copy left out (`job-copy.ts`): the kinds that run a program (hooks, MCP
   * servers, LSP servers, monitors), any other key of its manifest by name, component paths that
   * would leave the plugin, and `allowed-tools` taken out of its skills and commands.
   */
  leftOut?: string[];
}

export interface NotLoadedPlugin {
  plugin: string;
  code: NotLoadedCode;
  reason: string;
}

export interface PluginsRecord {
  loaded: LoadedPlugin[];
  notLoaded: NotLoadedPlugin[];
  /** What is wrong with the repo's settings file when it could not be read at all. */
  problem?: string;
}

/** Whether a job's plugins are worth a warning: a declared plugin it was not given, or settings that could not be read. */
export const pluginsWarn = (record: PluginsRecord): boolean => record.notLoaded.length > 0 || record.problem !== undefined;

/** The log line of a job's plugins. */
export function pluginsLogLine(record: PluginsRecord): string {
  if (record.problem !== undefined) {
    return `${record.problem}; the job runs without its plugins`;
  }
  const loaded = record.loaded.length;
  const missing = record.notLoaded.length;
  const given = `the job was given ${loaded} of the ${loaded + missing} ${loaded + missing === 1 ? 'plugin' : 'plugins'} its repo's settings turn on`;
  return missing === 0 ? given : `${given}; it runs without the others`;
}

/** Takes `secret` out of a text, as `[redacted]`; the text as it is when there is no secret. */
export function withoutSecret(text: string, secret: string | null): string {
  return secret ? text.split(secret).join('[redacted]') : text;
}
