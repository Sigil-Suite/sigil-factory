// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { DRAIN_MINUTES, drainAbout, drainBanner, MAX_DRAIN_REASON, parseDrainMinutes, type DrainState, type Overview } from '@sigil-factory/shared';
import { useState, type FormEvent } from 'react';
import { useResource } from '../resource.js';
import { ErrorNote, Info, useAction } from '../ui.js';

/** What a drain is for, behind the Info button beside the control that starts one. */
const DRAIN_HELP =
  'Lets the running jobs finish before a stop or an upgrade. No queued job starts; polling and webhooks still queue work. At the deadline the factory cancels what is still running, as a stop does. The factory does not stop by itself: stop or upgrade it once no job is running. Its next start ends the drain, and so does calling it off. The installers drain before an upgrade by themselves.';

/**
 * The line under the top bar on every signed-in screen while a drain is in force: how many jobs
 * are finishing and the deadline, in the factory's time zone, with who started it and why
 * behind its Info button. Nothing while there is no drain. It reads the overview the top bar's
 * status reads, so the two share one request.
 */
export function DrainBanner() {
  const { data } = useResource<Overview>('/api/overview', 10_000);
  if (!data?.drain) {
    return null;
  }
  return (
    <p role="status" aria-label="Drain" className="card banner row">
      <span>{drainBanner(data.drain, data.running, Date.now(), data.timeZone)}</span>
      <Info about="The drain">{drainAbout(data.drain, data.timeZone)}</Info>
    </p>
  );
}

/**
 * Starting a drain, with its deadline in minutes and a reason, and calling one off, beside the
 * queue's pause on the Queue and health screen. Both are an administrator's: a drain ends in a
 * stop and cancels what runs at its deadline. Anyone else sees the button held back, with why,
 * and not the boxes, which would only collect what a refused request carries.
 */
export function DrainControl({ drain, running, timeZone, reload }: { drain: DrainState | null; running: number; timeZone: string; reload: () => void }) {
  const action = useAction('The drain could not be changed.');
  const start = action.to('/api/drain');
  const callOff = action.to('/api/drain/cancel');
  const [minutes, setMinutes] = useState(String(DRAIN_MINUTES.default));
  const [reason, setReason] = useState('');

  if (drain) {
    return (
      <div className="stack" role="group" aria-label="Drain before a stop">
        <div className="row between">
          <p className="row">
            <span>{drainBanner(drain, running, Date.now(), timeZone)}. Queued jobs are held for the drain.</span>
            <Info about="The drain">{drainAbout(drain, timeZone)}</Info>
          </p>
          <button type="button" className="btn" {...callOff.gate()} onClick={() => void callOff.post({}, reload)}>
            Call off the drain
          </button>
        </div>
        <ErrorNote error={action.error} />
      </div>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseDrainMinutes(minutes);
    if (!parsed.ok) {
      action.setError(parsed.error);
      return;
    }
    void start.post({ deadlineMinutes: parsed.value, ...(reason.trim() ? { reason: reason.trim() } : {}) }, () => {
      setReason('');
      reload();
    });
  };
  const offered = !start.offer().disabled;
  return (
    <form className="stack" aria-label="Drain before a stop" onSubmit={submit}>
      <div className="row end">
        {offered && (
          <>
            <label className="field">
              Deadline in minutes
              <input type="text" inputMode="numeric" value={minutes} {...start.offer()} onChange={(event) => setMinutes(event.target.value)} />
            </label>
            <label className="field grow">
              Reason for the drain
              <input type="text" value={reason} maxLength={MAX_DRAIN_REASON} placeholder="Upgrading to a new version" {...start.offer()} onChange={(event) => setReason(event.target.value)} className="full" />
            </label>
          </>
        )}
        <button type="submit" className="btn" {...start.gate()}>
          Drain before a stop
        </button>
        <Info about="Draining before a stop">{DRAIN_HELP}</Info>
      </div>
      <ErrorNote error={action.error} />
    </form>
  );
}
