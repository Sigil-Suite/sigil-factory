// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ClaudeCredentialKind, ClaudeModelsView } from '@sigil-factory/shared';
import { plural, when } from '../format.js';
import { useResource } from '../resource.js';
import { ErrorNote, Pill, Titled, useAction } from '../ui.js';

/** Where the card is read from, and where Refresh posts. */
export const CLAUDE_MODELS_PATH = '/api/claude-models';
export const REFRESH_PATH = '/api/claude-models/refresh';

const CREDENTIAL_WORDS: Record<ClaudeCredentialKind, string> = { 'subscription-token': 'the Claude subscription token', 'api-key': 'the Claude API key' };

const ABOUT =
  "The models Claude offers the Claude credential jobs use, as Claude last listed them. The factory asks shortly after it starts, once a day, and whenever a Claude credential is stored, replaced, deleted or switched, and each time tests the credential with one short request first: a list fetched with a credential that did not pass is never kept. Refresh asks now, at most once every 10 minutes. The model boxes on the Settings screen suggest these models. A stage's model is never changed by the list, and the default model changes only with the factory itself.";

/**
 * The Health screen's Claude models card: when the list of models was fetched and with which
 * credential, how many it holds, how the last refresh ended (a refusal or a failure as a
 * warning), each stage's model that is not on it and what to choose instead (warnings), and
 * each that has a newer model of its family on it (notes). Refresh asks Claude now.
 */
export function ClaudeModels() {
  // The list changes when a credential does or once a day: once a minute is often enough.
  const { data, error, setData } = useResource<ClaudeModelsView>(CLAUDE_MODELS_PATH, 60_000);
  const action = useAction('The list of Claude models could not be refreshed.');
  const refresh = action.to(REFRESH_PATH);
  return (
    <section className="card stack" aria-label="Claude models">
      <div className="row between">
        <Titled title="Claude models" about={ABOUT} />
        {data && (
          <button type="button" className="btn" aria-label="Refresh the list of Claude models" {...refresh.gate()} onClick={() => void refresh.post<ClaudeModelsView>({}, setData)}>
            {action.busy ? 'Refreshing' : 'Refresh'}
          </button>
        )}
      </div>
      <ErrorNote error={action.error} />
      {data ? <Shown view={data} /> : error ? <ErrorNote error={error} /> : <p className="muted">Loading.</p>}
    </section>
  );
}

function Shown({ view }: { view: ClaudeModelsView }) {
  const last = view.lastRefresh;
  const failed = last !== null && (last.outcome === 'refused' || last.outcome === 'failed');
  return (
    <>
      <div>
        <Pill tone={view.fetchedAt === null ? 'wait' : view.notOffered.length > 0 || failed ? 'bad' : 'ok'}>{view.fetchedAt === null ? 'Not fetched yet' : plural(view.models.length, 'model')}</Pill>
      </div>
      {view.fetchedAt === null ? (
        <p className="muted">Not fetched yet; the list built into the factory is used.</p>
      ) : (
        <p>
          Fetched {when(view.fetchedAt)} with {view.credentialKind ? CREDENTIAL_WORDS[view.credentialKind] : 'a Claude credential'}.
        </p>
      )}
      {last && last.outcome !== 'fetched' && (
        <p role="note" aria-label={failed ? 'The last refresh failed' : 'Last refresh'} className={failed ? 'warning' : 'muted'}>
          Last refresh {when(last.at)}: {last.message}
        </p>
      )}
      <List label="Models Claude does not offer" items={view.notOffered} warning />
      <List label="Newer models on offer" items={view.newer} />
      <details>
        <summary>{view.fetchedAt === null ? 'The built-in list' : 'The models on the list'}</summary>
        <ul aria-label="The models">
          {view.models.map((model) => (
            <li key={model.id}>
              <span className="mono">{model.id}</span>
              {model.name && <span className="muted"> {model.name}</span>}
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

function List({ label, items, warning = false }: { label: string; items: string[]; warning?: boolean }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <div>
      <h3>{label}</h3>
      <ul aria-label={label}>
        {items.map((item) => (
          <li key={item} className={warning ? 'warning' : undefined}>
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
