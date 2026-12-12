// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { expiringCredentialLabel, scopeOfWebhookName, webhookUrlName } from './notifier.js';

const PROJECT = 'Contoso Labs';

describe('notification webhooks', () => {
  it('keeps each level\'s address under a name of its own', () => {
    const name = webhookUrlName('teams', { project: 'A/B @ C', repo: 'x/y' });
    expect(scopeOfWebhookName(name)).toEqual({ channel: 'teams', project: 'A/B @ C', repo: 'x/y' });
    expect(scopeOfWebhookName(webhookUrlName('slack', { project: PROJECT }))).toEqual({ channel: 'slack', project: PROJECT, repo: null });
    expect(scopeOfWebhookName(webhookUrlName('slack'))).toBeNull();
    // A name whose project is not properly encoded belongs to no level.
    expect(scopeOfWebhookName('slack-webhook-url@%E0%A4%A')).toBeNull();
    expect(scopeOfWebhookName('some-other-secret@Contoso%20Labs')).toBeNull();
  });
});

describe('what an expiring credential is called', () => {
  it('names each credential, and the part of the service principal that expires', () => {
    expect(expiringCredentialLabel({ name: 'azure-devops-pat', details: null })).toBe('Azure DevOps token');
    expect(expiringCredentialLabel({ name: 'azure-devops-service-principal', details: { tenantId: 't', clientId: 'c', method: 'certificate' } })).toBe("Azure DevOps service principal's certificate");
    expect(expiringCredentialLabel({ name: 'azure-devops-service-principal', details: { tenantId: 't', clientId: 'c', method: 'secret' } })).toBe("Azure DevOps service principal's client secret");
  });

  it('names the reader by the part of it that expires', () => {
    expect(expiringCredentialLabel({ name: 'azure-devops-reader', details: { kind: 'pat' } })).toBe('Azure DevOps reader token');
    expect(expiringCredentialLabel({ name: 'azure-devops-reader', details: { kind: 'service-principal', tenantId: 't', clientId: 'c', method: 'certificate' } })).toBe("Azure DevOps reader's certificate");
  });

  it('names no webhook address, and not the Slack bot token, which are never said to expire', () => {
    expect(expiringCredentialLabel({ name: 'slack-webhook-url', details: null })).toBeUndefined();
    expect(expiringCredentialLabel({ name: 'slack-bot-token', details: null })).toBeUndefined();
  });
});
