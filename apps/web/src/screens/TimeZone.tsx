// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { parseTimeZone, sameTimeZone, timeZoneNames, type SettingsView } from '@sigil-factory/shared';
import { useId, type FormEvent } from 'react';
import { ErrorNote, Titled, useAction, useDraft, useTypingHint, useViewerTimeZone } from '../ui.js';

/**
 * The Time zone card on the Settings screen, for the whole factory: the zone every day the factory counts is in.
 * A name can be typed or chosen from the list of every zone the browser knows, or the viewer's own zone taken with
 * one click. Every change answers with the settings as they now stand, which go to `took`.
 */
export function TimeZone({ timeZone, serverTimeZone, took }: { timeZone: string | null; serverTimeZone: string; took: (view: SettingsView) => void }) {
  const viewer = useViewerTimeZone();
  const stored = timeZone ?? '';
  const [text, setText] = useDraft(stored);
  const action = useAction('The time zone could not be saved.');
  const save = action.to('/api/settings/time-zone');
  // The list's id must be the only one on the page.
  const listId = `time-zones-${useId()}`;
  const hint = useTypingHint(text.trim() !== stored);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // The same check the server makes, so a typo is caught before anything is sent.
    const parsed = parseTimeZone(text);
    if (!parsed.ok) {
      action.setError(`${parsed.error} Nothing was changed.`);
      return;
    }
    void save.post({ timeZone: parsed.value }, took);
  };

  return (
    <section className="card stack" aria-label="Time zone">
      <Titled
        title="Time zone"
        about="The zone the factory counts its days in. Today on the Jobs screen, the daily cost cap, the Queue's spend today and the days of Analytics all begin at midnight there. Times of day are still shown in each person's own zone."
      />
      <ErrorNote error={action.error} />
      <p>
        {timeZone === null ? (
          'Not set, so days are counted in UTC.'
        ) : (
          <>
            Days are counted in <span className="mono">{timeZone}</span>.
          </>
        )}
      </p>
      <form onSubmit={submit} className="row end">
        <label className="field grow">
          The factory's time zone
          <input type="text" list={listId} spellCheck={false} autoComplete="off" placeholder="UTC" value={text} onChange={(event) => setText(event.target.value)} className="full" {...hint.box} {...save.offer()} />
        </label>
        <datalist id={listId}>
          {timeZoneNames().map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <button type="submit" className="btn primary" aria-label="Save the factory's time zone" {...save.gate(text.trim() === '' || text.trim() === stored)}>
          Save
        </button>
      </form>
      {hint.shown && <span className="muted">An IANA name such as America/New_York or Europe/Paris, or UTC. Type part of it to search the list.</span>}
      <div className="row">
        <button type="button" className="btn" aria-label={`Use my time zone (${viewer}) for the factory`} {...save.gate(timeZone !== null && sameTimeZone(timeZone, viewer))} onClick={() => void save.post({ timeZone: viewer }, took)}>
          Use my time zone ({viewer})
        </button>
      </div>
      <p className="muted">
        The server's own clock is set to <span className="mono">{serverTimeZone}</span>.
      </p>
    </section>
  );
}
