// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * The host names the agent's sandboxed commands may reach, as the setting holds them: a host
 * name such as `registry.npmjs.org`, or a wildcard such as `*.example.com` for every host
 * under a domain. The sandbox's proxy checks each connection a command makes against them,
 * by the name the command asked for. A scheme, a path or a port has no place in one.
 */

/**
 * The common package registries, so that a repo's own build can fetch what it depends on:
 * npm and Yarn, PyPI, NuGet, Maven Central, the Go module proxy and checksum database, and
 * crates.io.
 */
export const DEFAULT_ALLOWED_HOSTS: readonly string[] = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'files.pythonhosted.org',
  'api.nuget.org',
  'repo.maven.apache.org',
  'repo1.maven.org',
  'proxy.golang.org',
  'sum.golang.org',
  'crates.io',
  'static.crates.io',
  'index.crates.io',
];

/** The most hosts one level may list. */
export const MAX_ALLOWED_HOSTS = 200;

/** One label of a host name: letters, digits and hyphens, not starting or ending with a hyphen. */
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** A host as the setting keeps it: without the spaces around it, and in lower case. */
export const tidyHost = (text: string) => text.trim().toLowerCase();

/**
 * Why the text is not a host the setting takes, as a sentence, or null when it is one. It is
 * read as tidied (`tidyHost`).
 */
export function hostProblem(text: string): string | null {
  const host = tidyHost(text);
  const quoted = `"${text.trim()}"`;
  if (host === '') {
    return 'A host name cannot be empty.';
  }
  if (host.includes('://')) {
    return `${quoted} has a scheme: give the host name alone, such as registry.npmjs.org.`;
  }
  if (host.includes('/')) {
    return `${quoted} has a path: give the host name alone, such as registry.npmjs.org.`;
  }
  if (host.includes(':')) {
    return `${quoted} has a port: give the host name alone, such as registry.npmjs.org.`;
  }
  const name = host.startsWith('*.') ? host.slice(2) : host;
  if (name.length > 253 || !name.split('.').every((label) => LABEL.test(label))) {
    return `${quoted} is not a host name: use letters, digits, hyphens and dots, with "*." at the start for every host under a domain.`;
  }
  return null;
}
