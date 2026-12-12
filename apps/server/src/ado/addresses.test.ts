// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MAX_QUERY_URL_CHARS, onOrganization, searchOrganizationUrl, workItemQueryUrl, workItemsQueryUrl } from './addresses.js';

const ORG = 'https://dev.azure.com/example';

describe('onOrganization', () => {
  it('takes an address under the organization, case aside', () => {
    expect(onOrganization('https://dev.azure.com/example/c9ba/_apis/wit/attachments/1?fileName=a.png', ORG)).toBe(true);
    expect(onOrganization('https://DEV.azure.com/Example/_apis/wit/attachments/1', `${ORG}/`)).toBe(true);
    expect(onOrganization(ORG, ORG)).toBe(true);
  });

  it('refuses another host, scheme, organization or a user in the address, and what is not an address', () => {
    expect(onOrganization('https://evil.example/example/_apis/wit/attachments/1', ORG)).toBe(false);
    expect(onOrganization('http://dev.azure.com/example/_apis/x', ORG)).toBe(false);
    expect(onOrganization('https://dev.azure.com/example-other/_apis/x', ORG)).toBe(false);
    expect(onOrganization('https://someone@dev.azure.com/example/_apis/x', ORG)).toBe(false);
    expect(onOrganization('not an address', ORG)).toBe(false);
    expect(onOrganization(ORG, 'not an organization')).toBe(false);
  });
});

describe('workItemQueryUrl', () => {
  it("gives the project's Queries page the WIQL, with everything an address or a Markdown link could take for its own encoded", () => {
    const url = workItemQueryUrl('https://dev.azure.com/example/', 'Contoso Labs', "SELECT [System.Id] FROM WorkItems WHERE [System.Title] = 'O''Brien (a*b)!' AND [System.Id] IN (1, 2)");

    expect(url).toBe(
      'https://dev.azure.com/example/Contoso%20Labs/_workitems?_a=query&wiql=SELECT%20%5BSystem.Id%5D%20FROM%20WorkItems%20WHERE%20%5BSystem.Title%5D%20%3D%20%27O%27%27Brien%20%28a%2Ab%29%21%27%20AND%20%5BSystem.Id%5D%20IN%20%281%2C%202%29',
    );
    expect(url).not.toMatch(/[()[\]' ]/);
    expect(new URL(url).searchParams.get('wiql')).toBe("SELECT [System.Id] FROM WorkItems WHERE [System.Title] = 'O''Brien (a*b)!' AND [System.Id] IN (1, 2)");
    expect(new URL(url).searchParams.get('_a')).toBe('query');
  });
});

describe('workItemsQueryUrl', () => {
  const wiql = (url: string) => new URL(url).searchParams.get('wiql');

  it('lists the work items given, by ID', () => {
    const query = workItemsQueryUrl('https://dev.azure.com/example', 'Contoso Labs', [71, 73], 70);

    expect(query.exact).toBe(true);
    expect(wiql(query.url)).toBe('SELECT [System.Id], [System.WorkItemType], [System.Title], [System.State] FROM WorkItems WHERE [System.Id] IN (71, 73) ORDER BY [System.Id]');
  });

  it("lists the parent's children instead when the address would be too long, or when there is nothing to list", () => {
    const many = Array.from({ length: 400 }, (_, index) => 100_000 + index);
    const children = 'SELECT [System.Id], [System.WorkItemType], [System.Title], [System.State] FROM WorkItems WHERE [System.Parent] = 70 ORDER BY [System.Id]';

    const long = workItemsQueryUrl('https://dev.azure.com/example', 'Contoso Labs', many, 70);
    expect([long.exact, wiql(long.url)]).toEqual([false, children]);
    expect(long.url.length).toBeLessThanOrEqual(MAX_QUERY_URL_CHARS);
    expect(workItemsQueryUrl('https://dev.azure.com/example', 'Contoso Labs', [], 70)).toEqual({ url: long.url, exact: false });
    // As many as fit are listed: a hundred stories with six-digit IDs still are.
    expect(workItemsQueryUrl('https://dev.azure.com/example', 'Contoso Labs', many.slice(0, 100), 70).exact).toBe(true);
  });
});

describe('searchOrganizationUrl', () => {
  it("gives the search service's address of an organization at either of its addresses", () => {
    expect(searchOrganizationUrl(ORG)).toBe('https://almsearch.dev.azure.com/example');
    expect(searchOrganizationUrl(`${ORG}/`)).toBe('https://almsearch.dev.azure.com/example');
    expect(searchOrganizationUrl('https://example.visualstudio.com/')).toBe('https://example.almsearch.visualstudio.com');
  });

  it('gives none for a server of its own, a project address or what is not an address', () => {
    expect(searchOrganizationUrl('https://devops.example.com/tfs/DefaultCollection')).toBeNull();
    expect(searchOrganizationUrl(`${ORG}/Contoso%20Labs`)).toBeNull();
    expect(searchOrganizationUrl('https://example.visualstudio.com/DefaultCollection')).toBeNull();
    expect(searchOrganizationUrl('not an address')).toBeNull();
  });
});
