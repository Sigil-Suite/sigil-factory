// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { NO_NAME } from '../ado/identity.js';
import type { TagAdder } from './ports.js';
import { isFactoryApp, needsFactoryIdentity, triggerPermission, type FactoryIdentity } from './trigger-permission.js';

const APP: FactoryIdentity = { id: '5F1C6A2E-0000-4000-8000-000000000001', name: 'Sigil Factory app', kind: 'app' };
/** The app as the work item's history names it when it added the tag. */
const appAdder: TagAdder = {
  id: '5f1c6a2e-0000-4000-8000-000000000001',
  name: '7d1e4b2a-6c93-4f05-8a7e-2b9c0d4e6f13\\9a4c2e7b-1d58-4b36-b0f2-5e8a3c6d7f21',
  displayName: '7d1e4b2a-6c93-4f05-8a7e-2b9c0d4e6f13\\9a4c2e7b-1d58-4b36-b0f2-5e8a3c6d7f21',
  kind: 'app',
};
const ana: TagAdder = { id: 'id-ana', name: 'ana@example.com', displayName: 'Ana', kind: 'person' };

describe('whether a trigger tag may start a job', () => {
  it('lets through a tag added by someone on the list, whatever the credential, as started by their sign-in name', () => {
    for (const credential of ['pat', 'service-principal', null] as const) {
      expect(triggerPermission({ adder: ana, onList: true, credential, factory: null })).toEqual({ allowed: true, why: 'on-the-list', startedBy: 'ana@example.com' });
    }
    // The app on the list is let through by the list, as before this rule.
    expect(triggerPermission({ adder: appAdder, onList: true, credential: 'service-principal', factory: null })).toEqual({ allowed: true, why: 'on-the-list', startedBy: appAdder.name });
  });

  it("names the factory's own app by its name when the list lets its tag through, as with anyone in the organization allowed", () => {
    // Seen on the server on 27 November 2026: the history's tenant and app IDs were recorded instead.
    expect(triggerPermission({ adder: appAdder, onList: true, credential: 'service-principal', factory: APP })).toEqual({ allowed: true, why: 'on-the-list', startedBy: 'Sigil Factory app' });
    // With a personal access token the factory is the token's owner, never its app.
    expect(triggerPermission({ adder: appAdder, onList: true, credential: 'pat', factory: APP })).toEqual({ allowed: true, why: 'on-the-list', startedBy: appAdder.name });
    // Another app on the list keeps the history's name.
    expect(triggerPermission({ adder: { ...appAdder, id: 'another-app' }, onList: true, credential: 'service-principal', factory: APP })).toMatchObject({ startedBy: appAdder.name });
  });

  it('refuses a tag whose adder the history does not name', () => {
    expect(triggerPermission({ adder: null, onList: false, credential: 'service-principal', factory: APP })).toEqual({ allowed: false, why: 'nobody-found' });
  });

  it("lets through, as the service principal, a tag added by the factory's own app that is not on the list, as started by the name connectionData gives the app", () => {
    // Not the tenant and app IDs the history names it by.
    expect(triggerPermission({ adder: appAdder, onList: false, credential: 'service-principal', factory: APP })).toEqual({ allowed: true, why: 'the-factory-itself', startedBy: 'Sigil Factory app' });
  });

  it("names the app as the history does when connectionData gave it no name", () => {
    for (const name of [NO_NAME, '']) {
      const factory = { ...APP, name };
      expect(triggerPermission({ adder: appAdder, onList: false, credential: 'service-principal', factory })).toMatchObject({ allowed: true, startedBy: appAdder.displayName });
      expect(triggerPermission({ adder: { ...appAdder, displayName: '' }, onList: false, credential: 'service-principal', factory })).toMatchObject({ allowed: true, startedBy: appAdder.name });
    }
  });

  it("refuses with a personal access token even a tag added by the token's owner, the factory's own identity", () => {
    const owner: TagAdder = { ...ana, id: 'id-owner', name: 'owner@example.com' };
    expect(triggerPermission({ adder: owner, onList: false, credential: 'pat', factory: { id: 'id-owner', name: 'Owner', kind: 'person' } })).toEqual({ allowed: false, why: 'not-on-the-list' });
    expect(triggerPermission({ adder: appAdder, onList: false, credential: 'pat', factory: APP })).toEqual({ allowed: false, why: 'not-on-the-list' });
  });

  it('refuses, as the service principal, when the factory does not know who it is, and so leaves it to the list', () => {
    expect(triggerPermission({ adder: appAdder, onList: false, credential: 'service-principal', factory: null })).toEqual({ allowed: false, why: 'not-on-the-list' });
    expect(triggerPermission({ adder: appAdder, onList: false, credential: null, factory: APP })).toEqual({ allowed: false, why: 'not-on-the-list' });
  });

  it('refuses a person not on the list as the service principal, whose name is the same as the app', () => {
    const lookalike: TagAdder = { id: 'id-mallory', name: 'Sigil Factory app', displayName: 'Sigil Factory app', kind: 'person' };
    expect(triggerPermission({ adder: lookalike, onList: false, credential: 'service-principal', factory: APP })).toEqual({ allowed: false, why: 'not-on-the-list' });
  });
});

describe("the factory's own app", () => {
  it('is the identity with the same ID, compared without regard to case, that Azure DevOps says is an app', () => {
    expect(isFactoryApp(appAdder, APP)).toBe(true);
    // The history's descriptor may say neither; the ID decides.
    expect(isFactoryApp({ ...appAdder, kind: 'unknown' }, APP)).toBe(true);
  });

  it('is not an adder with another ID, no ID, or one the history marks as a person', () => {
    expect(isFactoryApp({ ...appAdder, id: 'another-app' }, APP)).toBe(false);
    expect(isFactoryApp({ ...appAdder, id: '' }, { ...APP, id: '' })).toBe(false);
    expect(isFactoryApp({ ...appAdder, kind: 'person' }, APP)).toBe(false);
  });

  it('is nobody when Azure DevOps says the factory is a person, or neither', () => {
    expect(isFactoryApp(appAdder, { ...APP, kind: 'person' })).toBe(false);
    expect(isFactoryApp(appAdder, { ...APP, kind: 'unknown' })).toBe(false);
  });
});

describe('whether intake must learn who the factory is', () => {
  it('for a tag whose adder the list does not allow, and for one it does that may be the factory’s app, so not a person', () => {
    expect(needsFactoryIdentity(appAdder, false)).toBe(true);
    expect(needsFactoryIdentity(ana, false)).toBe(true);
    expect(needsFactoryIdentity(appAdder, true)).toBe(true);
    expect(needsFactoryIdentity({ ...appAdder, kind: 'unknown' }, true)).toBe(true);
    expect(needsFactoryIdentity(ana, true)).toBe(false);
    expect(needsFactoryIdentity(null, false)).toBe(false);
  });
});
