// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { ADO_CREDENTIAL_CHOICES, CLAUDE_CHOICES, CREDENTIAL_NAMES, type AdoCredentialChoice, type ClaudeChoice, type CredentialsView } from '@sigil-factory/shared';
import { type ReactNode, useState } from 'react';
import { credentialLabel } from '../format.js';
import { useResource } from '../resource.js';
import { AdminTabs, ErrorNote, useAction } from '../ui.js';
import { ReaderCard, SecretCard, SERVICE_PRINCIPAL, ServicePrincipalCard } from './CredentialCard.js';

/** How often the screen is read again while the reader's access is being checked, which takes 15 seconds at most. */
export const CHECKING_POLL_MS = 1_000;

/** What the factory signs in with: which credential it uses for Azure DevOps and for Claude, and a card for each credential. */
export function Credentials() {
  // Read once, and again only while the server says the reader is being checked, until it says what it found.
  const [checking, setChecking] = useState(false);
  const { data, error, setData } = useResource<CredentialsView>('/api/credentials', checking ? CHECKING_POLL_MS : 0);
  const nowChecking = data?.reader?.access.state === 'checking';
  if (nowChecking !== checking) {
    setChecking(nowChecking);
  }

  if (!data) {
    return (
      <main className="wrap">
        <h1>Credentials</h1>
        {error ? <ErrorNote error={error} /> : <p className="muted">Loading.</p>}
      </main>
    );
  }
  return (
    <main className="wrap">
      <AdminTabs current="credentials" />
      <div>
        <h1>Credentials</h1>
        <p className="muted">What the factory signs in with. A value can be stored, replaced, tested and deleted, but never shown again: only its last four characters are kept for you to recognise it. Of the service principal, its tenant and client IDs are shown in full, and a certificate by its thumbprint.</p>
      </div>
      {!data.available && <ErrorNote error="The credential store is locked: the server has no master key, so nothing can be stored or tested." />}
      {data.available && !data.factory.running && (
        <p className="card" role="status">
          The factory is not running: {data.factory.reason}.{' '}
          {data.organizationUrl ? 'It starts as soon as what is missing is stored here.' : 'Set the organization URL on the server with the admin command, then restart the service.'}
        </p>
      )}
      {data.available && <AdoChoiceCard view={data} onChange={setData} />}
      {data.available && <ClaudeChoiceCard view={data} onChange={setData} />}
      {data.credentials.map((credential) =>
        credential.name === SERVICE_PRINCIPAL ? (
          <ServicePrincipalCard key={credential.name} credential={credential} view={data} onChange={setData} />
        ) : credential.name === CREDENTIAL_NAMES.azureDevOpsReader ? (
          <ReaderCard key={credential.name} credential={credential} view={data} onChange={setData} />
        ) : (
          <SecretCard key={credential.name} credential={credential} view={data} onChange={setData} />
        ),
      )}
    </main>
  );
}

const CHOICE_LABELS: Record<ClaudeChoice, string> = { auto: 'Whichever is stored', subscription: 'Subscription', 'api-key': 'API key' };
const ADO_CHOICE_LABELS: Record<AdoCredentialChoice, string> = { pat: 'Personal access token', 'service-principal': 'Service principal' };
const ADO_CHOICE_NAMES: Record<AdoCredentialChoice, string> = { pat: 'personal access token', 'service-principal': 'service principal' };

/**
 * A card that chooses one of a few credentials, saved as soon as it is chosen: its heading
 * and what the choice means beside the choices, then what the choice means right now.
 */
function ChoiceCard<C extends string>({
  name,
  heading,
  about,
  group,
  choices,
  labels,
  chosen,
  path,
  onChange,
  children,
}: {
  /** The card's name, for a screen reader. */
  name: string;
  heading: string;
  about: string;
  /** The name of the group of choices. */
  group: string;
  choices: readonly C[];
  labels: Record<C, string>;
  chosen: C;
  path: string;
  onChange: (view: CredentialsView) => void;
  /** What the choice means now. */
  children: ReactNode;
}) {
  const action = useAction('The choice could not be saved.');
  const choose = action.to(path);
  return (
    <section className="card stack" aria-label={name}>
      <div className="row between">
        <div>
          <h2>{heading}</h2>
          <p className="muted">{about}</p>
        </div>
        <div className="seg" role="group" aria-label={group}>
          {choices.map((choice) => (
            <button key={choice} type="button" className={chosen === choice ? 'on' : ''} aria-pressed={chosen === choice} {...choose.gate()} onClick={() => void choose.post({ use: choice }, onChange)}>
              {labels[choice]}
            </button>
          ))}
        </div>
      </div>
      {children}
      {action.error && (
        <p role="alert" className="alert">
          {action.error}
        </p>
      )}
    </section>
  );
}

/** Chooses which credential the factory signs in to Azure DevOps with, and says what that means right now. */
function AdoChoiceCard({ view, onChange }: { view: CredentialsView; onChange: (view: CredentialsView) => void }) {
  const chosen = ADO_CHOICE_NAMES[view.azureDevOpsChoice];
  return (
    <ChoiceCard
      name="Which credential the factory signs in to Azure DevOps with"
      heading="The factory signs in to Azure DevOps with"
      about="Azure DevOps shows everything the factory does under the name of whoever the credential belongs to: the token's owner, or the app. It never falls back to the other. A change applies from the next request, with no restart."
      group="Azure DevOps credential"
      choices={ADO_CREDENTIAL_CHOICES}
      labels={ADO_CHOICE_LABELS}
      chosen={view.azureDevOpsChoice}
      path="/api/credentials/azure-devops-choice"
      onChange={onChange}
    >
      {view.azureDevOpsInUse ? (
        <p>
          The factory now signs in with the <strong>{chosen}</strong>.
        </p>
      ) : (
        <p role="alert" className="alert">
          The {chosen} is chosen but not stored, so the factory cannot reach Azure DevOps. Store it below or choose the other.
        </p>
      )}
    </ChoiceCard>
  );
}

/** Chooses which Claude credential jobs use, and says what that means right now. */
function ClaudeChoiceCard({ view, onChange }: { view: CredentialsView; onChange: (view: CredentialsView) => void }) {
  const inUse = view.claudeInUse ? credentialLabel(view.claudeInUse) : null;
  return (
    <ChoiceCard
      name="Which Claude credential jobs use"
      heading="Jobs sign in to Claude with"
      about="A job uses one credential and never falls back to the other, so this decides whether it counts against the subscription or is billed to the API account. It applies from the next job."
      group="Claude credential for jobs"
      choices={CLAUDE_CHOICES}
      labels={CHOICE_LABELS}
      chosen={view.claudeChoice}
      path="/api/credentials/claude-choice"
      onChange={onChange}
    >
      {inUse ? (
        <p>
          Jobs now use the <strong>{inUse}</strong>
          {view.claudeChoice === 'auto' ? ' (the subscription token is preferred when both are stored).' : '.'}
        </p>
      ) : (
        <p role="alert" className="alert">
          {view.claudeChoice === 'auto' ? 'No Claude credential is stored, so jobs will fail. Store one below.' : `The ${view.claudeChoice === 'api-key' ? 'API key' : 'subscription'} is chosen but not stored, so jobs will fail. Store it below or choose the other.`}
        </p>
      )}
    </ChoiceCard>
  );
}
