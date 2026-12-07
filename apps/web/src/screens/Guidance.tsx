// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { MAX_GUIDANCE_CHARS, type RepoGuidance, type SettingsView } from '@sigil-factory/shared';
import { useState, type ReactNode } from 'react';
import { GUIDANCE_KEYS, pieceLabel, type InheritedGuidance } from '../settings-levels.js';
import { Info, Titled, type Sender } from '../ui.js';

/**
 * What the team wants the agent to know, for every stage or for one, at one level: every
 * repository, one project or one repo. `target` names the level in the names of the form
 * and its Save, `send` is where it is saved, with `where` (the project, and the repo) in
 * the request, and the children explain what the level is, behind an Info button beside
 * Save. The boxes hold a draft until
 * Save, so the screen gives each level an editor of its own.
 */
export function GuidanceEditor({ guidance, target, send, where = {}, took, children }: { guidance: RepoGuidance; target: string; send: Sender; where?: Record<string, string>; took: (view: SettingsView) => void; children: ReactNode }) {
  const [draft, setDraft] = useState<RepoGuidance>(guidance);
  const [saved, setSaved] = useState(false);
  const tooLong = GUIDANCE_KEYS.some((key) => (draft[key] ?? '').length > MAX_GUIDANCE_CHARS);
  return (
    <form
      aria-label={`Guidance for ${target}`}
      className="stack inset"
      onSubmit={(event) => {
        event.preventDefault();
        setSaved(false);
        void send.post({ ...where, guidance: draft }, took).then(setSaved);
      }}
    >
      <div className="columns gap-12">
        {GUIDANCE_KEYS.map((key) => (
          <label key={key} className="field">
            {pieceLabel(key)}
            <textarea
              className="code box"
              rows={key === 'all' ? 6 : 3}
              maxLength={MAX_GUIDANCE_CHARS}
              value={draft[key] ?? ''}
              // Readable by everyone; typed into only by someone who may save it.
              {...send.offer()}
              onChange={(event) => {
                setDraft({ ...draft, [key]: event.target.value });
                setSaved(false);
              }}
            />
          </label>
        ))}
      </div>
      <div className="row">
        <button type="submit" className="btn primary" aria-label={`Save guidance for ${target}`} {...send.gate(tooLong)}>
          Save guidance
        </button>
        <Info about={`How guidance for ${target} is used`}>{children}</Info>
        <span role="status" className="muted">
          {saved ? 'Saved.' : ''}
        </span>
      </div>
    </form>
  );
}

/**
 * What the levels above already say, read-only, above the editor of a project or a repo.
 * Guidance adds up, so an agent here is given all of this before what the level writes.
 * Each source links to the level it is edited at.
 */
export function GuidanceFromAbove({ above }: { above: InheritedGuidance[] }) {
  return (
    <section aria-label="Guidance from the levels above" className="stack gap-10 separator-below">
      <Titled as="h3" title="From the levels above" about="An agent is given this first, then what is written here. To change it, follow the link to its level." />
      {above.length === 0 && <p className="muted">The levels above say nothing, so an agent is given only what is written here.</p>}
      {above.map((entry) => (
        <div key={entry.href} role="group" aria-label={entry.source} className="stack gap-6">
          <a href={entry.href}>{entry.source}</a>
          <dl className="stack gap-6" style={{ margin: 0 }}>
            {entry.pieces.map((piece) => (
              <div key={piece.key}>
                <dt className="k">{piece.label}</dt>
                <dd className="code" style={{ margin: 0 }}>
                  {piece.text}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}
