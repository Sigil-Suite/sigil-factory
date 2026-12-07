// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ADO_CREDENTIAL_CHOICES, CLAUDE_CHOICES } from '@sigil-factory/shared';
import { describe, expect, it } from 'vitest';
import { ADO_CREDENTIAL_NAMES, isAdoCredentialChoice, isClaudeChoice } from './choices.js';

describe('isAdoCredentialChoice', () => {
  it('knows the personal access token and the service principal, and nothing else', () => {
    expect(ADO_CREDENTIAL_CHOICES).toEqual(['pat', 'service-principal']);
    expect(isAdoCredentialChoice('pat')).toBe(true);
    expect(isAdoCredentialChoice('service-principal')).toBe(true);
    for (const other of ['auto', 'PAT', '', null, undefined, 1]) {
      expect(isAdoCredentialChoice(other)).toBe(false);
    }
  });

  it('signs in with the credential of the same name for each choice', () => {
    expect(ADO_CREDENTIAL_NAMES).toEqual({ pat: 'azure-devops-pat', 'service-principal': 'azure-devops-service-principal' });
  });
});

describe('isClaudeChoice', () => {
  it('knows the subscription, the API key and whichever is stored, and nothing else', () => {
    expect(CLAUDE_CHOICES.every(isClaudeChoice)).toBe(true);
    for (const other of ['Auto', 'pat', 'subscription-token', '', null, undefined, 1]) {
      expect(isClaudeChoice(other), String(other)).toBe(false);
    }
  });
});
