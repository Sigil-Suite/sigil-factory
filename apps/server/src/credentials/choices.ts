// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ADO_CREDENTIAL_CHOICES, CLAUDE_CHOICES, CREDENTIAL_NAMES, type AdoCredentialChoice, type ClaudeChoice, type CredentialName } from '@sigil-factory/shared';

/**
 * The choice of which credential the factory uses, for Claude and for Azure DevOps: whether
 * a value read back or asked for is a choice, and the credential each Azure DevOps choice
 * signs in with. The choices themselves are in the shared package, since the dashboard
 * offers them.
 */

export const isClaudeChoice = (value: unknown): value is ClaudeChoice => CLAUDE_CHOICES.includes(value as ClaudeChoice);

export const isAdoCredentialChoice = (value: unknown): value is AdoCredentialChoice => ADO_CREDENTIAL_CHOICES.includes(value as AdoCredentialChoice);

/** The credential each Azure DevOps choice signs in with. */
export const ADO_CREDENTIAL_NAMES: Record<AdoCredentialChoice, CredentialName> = {
  pat: CREDENTIAL_NAMES.azureDevOpsPat,
  'service-principal': CREDENTIAL_NAMES.azureDevOpsServicePrincipal,
};
