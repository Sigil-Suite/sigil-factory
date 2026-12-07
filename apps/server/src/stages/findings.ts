// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { literalText } from './feedback.js';

export type Severity = 'high' | 'medium' | 'low';

export interface Finding {
  severity: Severity;
  comment: string;
  file?: string;
  line?: number;
  /** The open thread of an earlier review of the pull request that already makes this finding: the review opens no new thread for it (`earlier-findings.ts`). */
  repeats?: number;
}

export interface ParsedReview {
  /** The review with the machine-readable block removed. */
  summary: string;
  /** Null when the agent's answer had no usable findings block. */
  findings: Finding[] | null;
}

const SEVERITIES: Severity[] = ['high', 'medium', 'low'];
/** The last fenced block labelled `findings` (or `json`, which agents sometimes write instead). */
const OPENING = /```(?:findings|json)[ \t]*\r?\n/g;
const BLOCK = /^```(?:findings|json)[ \t]*\r?\n([\s\S]*?)```\s*$/;

/**
 * Splits a review into its prose and its list of findings. The agent is asked to end
 * with a fenced `findings` block holding a JSON array; anything unusable in it is
 * dropped, and a missing or broken block yields `findings: null` so the caller can
 * fall back to posting the review as written.
 */
export function parseReview(text: string): ParsedReview {
  const trimmed = text.trim();
  // Start from the last opening fence, so an earlier code block in the prose is left alone.
  const openings = [...trimmed.matchAll(OPENING)];
  const start = openings.at(-1)?.index;
  const match = start === undefined ? null : BLOCK.exec(trimmed.slice(start));
  if (!match || start === undefined) {
    return { summary: trimmed, findings: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]!);
  } catch {
    return { summary: trimmed, findings: null };
  }
  if (!Array.isArray(parsed)) {
    return { summary: trimmed, findings: null };
  }
  const findings: Finding[] = [];
  for (const entry of parsed) {
    if (entry === null || typeof entry !== 'object') {
      continue;
    }
    const { severity, comment, file, line, repeats } = entry as Record<string, unknown>;
    if (typeof comment !== 'string' || comment.trim().length === 0) {
      continue;
    }
    findings.push({
      severity: SEVERITIES.includes(severity as Severity) ? (severity as Severity) : 'medium',
      comment: comment.trim(),
      ...(typeof file === 'string' && file.trim().length > 0 ? { file: file.trim() } : {}),
      ...(typeof line === 'number' && Number.isInteger(line) && line > 0 ? { line } : {}),
      ...(typeof repeats === 'number' && Number.isInteger(repeats) && repeats > 0 ? { repeats } : {}),
    });
  }
  return { summary: trimmed.slice(0, start).trim(), findings };
}

/**
 * The text of the pull request thread for one finding. `name` is what the deployment calls the
 * factory; `credit`, the line naming the model that checked the change and the ones that wrote
 * it (`modelsLine`), comes before the review's own line when given.
 */
export function findingComment(finding: Finding, name: string, credit: string | null = null): string {
  const label = { high: 'High', medium: 'Medium', low: 'Low' }[finding.severity];
  return `**${label} severity.** ${finding.comment}${credit ? `\n\n${credit}` : ''}\n\n_${literalText(name)} review._`;
}
