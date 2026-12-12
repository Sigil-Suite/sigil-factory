// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0

/** Whether an address is on the organization: the same scheme and host, and under its path. */
export function onOrganization(address: string, organizationUrl: string): boolean {
  let target: URL;
  let organization: URL;
  try {
    target = new URL(address);
    organization = new URL(organizationUrl);
  } catch {
    return false;
  }
  const base = organization.pathname.replace(/[/]+$/, '').toLowerCase();
  const pathname = target.pathname.toLowerCase();
  return target.protocol === organization.protocol && target.host.toLowerCase() === organization.host.toLowerCase() && target.username === '' && (pathname === base || pathname.startsWith(`${base}/`));
}

/**
 * The address of the organization's search service, where Code Search and work item search
 * answer: `https://almsearch.dev.azure.com/<org>` for `https://dev.azure.com/<org>`, and
 * `https://<org>.almsearch.visualstudio.com` for the older `https://<org>.visualstudio.com`.
 * Null for any other address, such as a server of one's own, where the service's address is not known.
 */
export function searchOrganizationUrl(organizationUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(organizationUrl);
  } catch {
    return null;
  }
  const host = url.host.toLowerCase();
  const path = url.pathname.replace(/[/]+$/, '');
  if (host === 'dev.azure.com' && /^\/[^/]+$/.test(path)) {
    return `${url.protocol}//almsearch.dev.azure.com${path}`;
  }
  const legacy = /^([^.]+)\.visualstudio\.com$/.exec(host);
  return legacy && path === '' ? `${url.protocol}//${legacy[1]}.almsearch.visualstudio.com` : null;
}

/** How long an address of a query may be: the longest the web page is known to take from a link, with room to spare. */
export const MAX_QUERY_URL_CHARS = 1_900;

/**
 * The address of the web page that runs a work item query written out in the link, with
 * nothing saved: the project's Queries page, given the WIQL. Everything in the WIQL that an
 * address or a Markdown link could take for its own is percent-encoded, the brackets and the
 * quotes included, so the address can stand in a comment as a link's target.
 */
export function workItemQueryUrl(organizationUrl: string, project: string, wiql: string): string {
  const encoded = encodeURIComponent(wiql).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${organizationUrl.replace(/[/]+$/, '')}/${encodeURIComponent(project)}/_workitems?_a=query&wiql=${encoded}`;
}

const QUERY_COLUMNS = 'SELECT [System.Id], [System.WorkItemType], [System.Title], [System.State] FROM WorkItems';

/**
 * The address of a query that lists the work items given, by ID. With so many that the
 * address would pass `MAX_QUERY_URL_CHARS`, it lists the children of `parentId` instead, which
 * holds them all and others beside: `exact` says which it is.
 */
export function workItemsQueryUrl(organizationUrl: string, project: string, ids: readonly number[], parentId: number): { url: string; exact: boolean } {
  const listed = workItemQueryUrl(organizationUrl, project, `${QUERY_COLUMNS} WHERE [System.Id] IN (${ids.join(', ')}) ORDER BY [System.Id]`);
  if (ids.length > 0 && listed.length <= MAX_QUERY_URL_CHARS) {
    return { url: listed, exact: true };
  }
  return { url: workItemQueryUrl(organizationUrl, project, `${QUERY_COLUMNS} WHERE [System.Parent] = ${parentId} ORDER BY [System.Id]`), exact: false };
}
