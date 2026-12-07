// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { RecordExport, RecordSubject } from '@sigil-factory/shared';
import { useState } from 'react';
import { count } from './format.js';
import { useAction, type Action, type Sender } from './ui.js';

/** Where a record is exported from. Operators and administrators may; the role rule says so (`roles.ts`). */
export const RECORDS_EXPORT = '/api/records/export';

/** Has the browser save `content` as a file called `fileName`, byte for byte as the server sent it. */
export function saveText(fileName: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** A card's way to export records: the control's sender, its refusal, and the file last saved. */
export interface RecordExports {
  action: Action;
  sender: Sender;
  saved: RecordExport | null;
  /** Asks for the record of the subject and saves the file the server sends. */
  exportRecord: (subject: RecordSubject) => void;
}

export function useRecordExports(): RecordExports {
  const action = useAction('The record could not be exported.');
  const sender = action.to(RECORDS_EXPORT);
  const [saved, setSaved] = useState<RecordExport | null>(null);
  const exportRecord = (subject: RecordSubject) => {
    setSaved(null);
    void sender.post<RecordExport>(subject, (answer) => {
      saveText(answer.fileName, answer.content);
      setSaved(answer);
    });
  };
  return { action, sender, saved, exportRecord };
}

/** What was saved, with the hash that shows later that the file has not changed. */
export function SavedRecord({ saved }: { saved: RecordExport | null }) {
  return saved ? (
    <p role="status" className="anywhere">
      Saved {saved.fileName} ({count(saved.bytes)} bytes). Its SHA-256 is <span className="mono">{saved.sha256}</span>, which the audit log records with the export.
    </p>
  ) : null;
}
