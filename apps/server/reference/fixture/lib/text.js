// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/** Text helpers for task titles. */

/** A title as a lower-case slug: words joined by single dashes, nothing else. */
export function slugify(title) {
  return String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** The text cut to at most `max` characters, ending in an ellipsis when it was cut. */
export function truncate(text, max) {
  const value = String(text);
  if (value.length <= max) {
    return value;
  }
  return `${value.slice(0, max)}…`;
}
