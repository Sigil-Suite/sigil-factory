// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { csvCell, dayToTime, JOB_EXPORT_COLUMNS, sendFile, toCsv } from './export.js';

describe('export helpers', () => {
  it('reads a day as its first or last millisecond in UTC', () => {
    expect(dayToTime('2026-11-24')).toBe(Date.UTC(2026, 10, 24));
    expect(dayToTime('2026-11-24', true)).toBe(Date.UTC(2026, 10, 25) - 1);
    for (const text of [undefined, '', 'today', '2026-13-01', '2026-02-30', '24/11/2026']) {
      expect(dayToTime(text), String(text)).toBeUndefined();
    }
  });

  it("reads a day in the factory's time zone, which may be 23 hours long", () => {
    // Summer time starts in New York on 8 March 2026, so that day runs from 05:00 UTC to 04:00 UTC the next day.
    expect(dayToTime('2026-03-08', false, 'America/New_York')).toBe(Date.parse('2026-03-08T05:00:00Z'));
    expect(dayToTime('2026-03-08', true, 'America/New_York')).toBe(Date.parse('2026-03-09T04:00:00Z') - 1);
    expect(dayToTime('2026-02-30', true, 'America/New_York')).toBeUndefined();
  });

  it('quotes what needs quoting and defuses formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell(null)).toBe('');
    expect(csvCell(42)).toBe('42');
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell({ branch: 'x' })).toBe('"{""branch"":""x""}"');
    for (const formula of ['=1+1', '+1', '-1', '@SUM(A1)']) {
      expect(csvCell(formula), formula).toBe(`'${formula}`);
    }
  });

  it('leaves a missing value empty and defuses a cell that starts with a tab or a return', () => {
    expect(csvCell(undefined)).toBe('');
    expect(csvCell('\t=1+1')).toBe("'\t=1+1");
    expect(csvCell('\r=1+1')).toBe('"\'\r=1+1"');
    expect(csvCell(false)).toBe('false');
    expect(csvCell(0)).toBe('0');
  });

  it('sends a file the browser saves and does not keep', () => {
    const headers: Record<string, string> = {};
    let sent: string | undefined;
    const reply = {
      header(name: string, value: string) {
        headers[name] = value;
        return reply;
      },
      send(body: string) {
        sent = body;
        return reply;
      },
    };

    expect(sendFile(reply as never, 'sigil-factory-jobs', 'csv', 'a,b\r\n')).toBe(reply);
    expect(headers).toEqual({ 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="sigil-factory-jobs.csv"', 'cache-control': 'no-store' });
    expect(sent).toBe('a,b\r\n');

    sendFile(reply as never, 'sigil-factory-audit', 'json', '[]');
    expect(headers['content-type']).toBe('application/json; charset=utf-8');
    expect(headers['content-disposition']).toBe('attachment; filename="sigil-factory-audit.json"');
  });

  it('writes a header and one line per row', () => {
    expect(toCsv(['a', 'b'], [{ a: 1, b: 'x' }, { a: 2, c: 'ignored' }])).toBe('a,b\r\n1,x\r\n2,\r\n');
  });

  it("puts each job's peak memory and CPU time in the job export, after its duration", () => {
    const at = (column: (typeof JOB_EXPORT_COLUMNS)[number]) => JOB_EXPORT_COLUMNS.indexOf(column);
    expect(JOB_EXPORT_COLUMNS.slice(at('numTurns'), at('attempts') + 1)).toEqual(['numTurns', 'durationMs', 'peakMemoryMb', 'cpuSeconds', 'attempts']);
    expect(new Set(JOB_EXPORT_COLUMNS).size).toBe(JOB_EXPORT_COLUMNS.length);

    const [header, measured, notMeasured] = toCsv(JOB_EXPORT_COLUMNS, [
      { id: 'measured', durationMs: 600_000, peakMemoryMb: 812, cpuSeconds: 41.25 },
      { id: 'older', durationMs: 600_000, peakMemoryMb: null, cpuSeconds: null },
    ]).split('\r\n');
    const figures = (line: string) => line.split(',').slice(at('durationMs'), at('cpuSeconds') + 1);
    expect(figures(header!)).toEqual(['durationMs', 'peakMemoryMb', 'cpuSeconds']);
    expect(figures(measured!)).toEqual(['600000', '812', '41.25']);
    // Not measured (off Linux, and for older jobs): empty, not 0.
    expect(figures(notMeasured!)).toEqual(['600000', '', '']);
  });
});
