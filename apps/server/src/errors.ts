// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/** What was thrown, as text: an error's message, or anything else written out as it is. */
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
