// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { StagePrompt } from './prompts.js';

/**
 * How the factory's own instructions are added to a stage's prompt, with no I/O: the safety
 * impact section of a safety-critical repo (`withSafetyImpact`), and the test stage's
 * instructions for independent checking (`withIndependentTest`). The runner adds them in one
 * fixed order, the safety impact first, so that the same settings give the same instructions
 * and the same version every time.
 */

/**
 * The prompt with `text` after its instructions, and its version marked with `+<tag>-` and the
 * first eight hex digits of the text's SHA-256, so a job's record shows that it was given the
 * text, and which wording. With no text, or only spaces, the prompt is returned as it is.
 */
export function withFactorySection(prompt: StagePrompt, tag: string, text: string | null): StagePrompt {
  const added = text?.replace(/\r\n/g, '\n').trim();
  if (!added) {
    return prompt;
  }
  return {
    ...prompt,
    instructions: `${prompt.instructions}\n\n${added}`,
    version: `${prompt.version}+${tag}-${createHash('sha256').update(added).digest('hex').slice(0, 8)}`,
  };
}
