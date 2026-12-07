// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { brandName, DEFAULT_BRAND_NAME } from '@sigil-factory/shared';

/**
 * The name as git will take it for the author of a commit. Git drops `<`, `>` and line
 * breaks from a name, and the dots, commas, colons, semicolons, quotes and spaces at
 * either end of it, and refuses to commit under a name with nothing left. So those go
 * here first, and a name that is nothing else is the default.
 */
export function gitAuthorName(name: string | null | undefined): string {
  const kept = brandName(name)
    .replace(/[<>\p{Cc}\p{Zl}\p{Zp}]/gu, '')
    .replace(/^[\s.,:;"'\\]+|[\s.,:;"'\\]+$/g, '');
  return kept === '' ? DEFAULT_BRAND_NAME : kept;
}
