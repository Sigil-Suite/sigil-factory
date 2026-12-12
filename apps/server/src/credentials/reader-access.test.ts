// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { WriteScopes } from '../orchestrator/ports.js';
import { checkFailed, judgeServicePrincipal, judgeToken, ownerName, readerAccessLog } from './reader-access.js';

const AT = Date.parse('2026-12-11T12:00:00Z');
const OWNER = 'Reader (reader@example.com)';
const ALL_GRANTED: WriteScopes = { workItems: 'granted', code: 'granted', pullRequestThreads: 'granted', wiki: 'granted', builds: 'granted' };
const ALL_REFUSED: WriteScopes = { workItems: 'refused', code: 'refused', pullRequestThreads: 'refused', wiki: 'refused', builds: 'refused' };

describe('whom a reader belongs to', () => {
  it('is named with its sign-in name where that differs, by name alone where it does not, and not at all when nobody was named', () => {
    expect(ownerName({ id: 'id-1', name: 'Reader', signIn: 'reader@example.com', kind: 'person' })).toBe(OWNER);
    expect(ownerName({ id: 'id-1', name: 'reader@example.com', signIn: 'reader@example.com', kind: 'person' })).toBe('reader@example.com');
    expect(ownerName({ id: 'id-2', name: 'Sigil Factory reader', signIn: '', kind: 'app' })).toBe('Sigil Factory reader');
    expect(ownerName(null)).toBeNull();
  });
});

describe('a reader token', () => {
  it('has no write access found when Azure DevOps refused every change for want of a scope, saying what was checked and what was not', () => {
    expect(judgeToken(OWNER, ALL_REFUSED, AT)).toEqual({
      state: 'read-only',
      owner: OWNER,
      checkedAt: AT,
      message:
        'No write access found: Azure DevOps refused a change of work items, code, pull request comments, wikis and builds for want of a scope. Other scopes, such as Packaging, Release and Service Connections, are not checked.',
    });
  });

  it('can write when its scopes let it change any of them, and says which', () => {
    expect(judgeToken(OWNER, ALL_GRANTED, AT)).toMatchObject({ state: 'can-write', message: expect.stringContaining('change work items, code, pull request comments, wikis and builds.') });
    expect(judgeToken(OWNER, { ...ALL_REFUSED, workItems: 'granted' }, AT)).toMatchObject({ state: 'can-write', message: expect.stringContaining('change work items.') });
    expect(judgeToken(OWNER, { ...ALL_REFUSED, code: 'granted', builds: 'granted' }, AT)).toMatchObject({ state: 'can-write', message: expect.stringContaining('change code and builds.') });
    expect(judgeToken(OWNER, { ...ALL_REFUSED, pullRequestThreads: 'granted' }, AT)).toMatchObject({ state: 'can-write' });
    expect(judgeToken(OWNER, { ...ALL_REFUSED, wiki: 'granted' }, AT)).toMatchObject({ state: 'can-write' });
  });
});

describe('a reader service principal', () => {
  it('has no write access found with none of the write permissions checked, saying what was checked and what was not', () => {
    expect(judgeServicePrincipal(OWNER, [], AT)).toEqual({
      state: 'read-only',
      owner: OWNER,
      checkedAt: AT,
      message:
        "No write access found: it has none of the write permissions of Git repositories, area nodes or the project itself, on any project it can see. Permissions on single branches, iteration nodes, pipelines' and releases' own permissions, service connections and the organization's settings are not checked.",
    });
  });

  it('says what it could not look at, when it found no write', () => {
    const access = judgeServicePrincipal(OWNER, [], AT, ['the area nodes below Contoso Labs\\Deep, deeper than the 10 levels read']);
    expect(access.state).toBe('read-only');
    expect(access.message).toMatch(/^No write access found: .* Not fully checked: the area nodes below Contoso Labs\\Deep, deeper than the 10 levels read\.$/);
    expect(judgeServicePrincipal(OWNER, [], AT, []).message).not.toContain('Not fully checked');
  });

  it('names where a permission on a child area applies', () => {
    expect(judgeServicePrincipal(OWNER, [{ project: 'Contoso Labs', repo: null, area: 'Team\\Web', permission: 'Edit work items in this node' }], AT).message).toContain('Edit work items in this node on Contoso Labs\\Team\\Web.');
  });

  it('can write with any write permission, naming the first three and counting the rest', () => {
    const one = judgeServicePrincipal(OWNER, [{ project: 'Contoso Labs', repo: 'Contoso Web', area: null, permission: 'Contribute' }], AT);
    expect(one).toMatchObject({ state: 'can-write', message: expect.stringContaining('The app can write: Contribute on Contoso Labs/Contoso Web. ') });

    const many = judgeServicePrincipal(
      OWNER,
      [
        { project: 'Contoso Labs', repo: null, area: null, permission: 'Contribute' },
        { project: 'Contoso Labs', repo: null, area: null, permission: 'Create branch' },
        { project: 'Contoso Labs', repo: 'Contoso Web', area: null, permission: 'Contribute' },
        { project: 'Contoso Labs', repo: null, area: null, permission: 'Edit work items in this node' },
        { project: 'Fabrikam', repo: null, area: null, permission: 'Contribute' },
      ],
      AT,
    );
    expect(many.message).toContain('Contribute on Contoso Labs, Create branch on Contoso Labs, Contribute on Contoso Labs/Contoso Web, and 2 more.');
  });
});

describe('a check that could not tell', () => {
  it('says why, once, with the owner if it was found', () => {
    expect(checkFailed(OWNER, 'Azure DevOps GET connectionData failed with 500: busy.', AT)).toEqual({ state: 'unknown', owner: OWNER, checkedAt: AT, message: 'Whether it can write could not be told: Azure DevOps GET connectionData failed with 500: busy.' });
  });
});

describe('what the log says', () => {
  it('warns of a reader that can write or was not checked, and tells of one that is read-only', () => {
    expect(readerAccessLog(judgeToken(OWNER, ALL_GRANTED, AT), 'pat')).toEqual({ level: 'warn', message: expect.stringMatching(/^the reader token can write, though discovery only reads: The token can write/) });
    expect(readerAccessLog(checkFailed(null, 'no organization URL is set', AT), 'service-principal')).toEqual({ level: 'warn', message: expect.stringMatching(/^the reader service principal was not checked: /) });
    expect(readerAccessLog(judgeServicePrincipal(null, [], AT), 'service-principal')).toEqual({ level: 'info', message: expect.stringMatching(/^the reader service principal: No write access found: /) });
  });
});
