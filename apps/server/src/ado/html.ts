// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * Turns the HTML that Azure DevOps stores in rich-text fields into plain text for a
 * prompt: block elements become line breaks, list items get a dash, tags are dropped
 * and entities are decoded. Text that is not HTML passes through unchanged.
 */
export function htmlToText(html: string | null | undefined): string {
  if (!html) {
    return '';
  }
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    // Keep where a link points: the address may be the only place a repo is named.
    .replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi, (_whole, double: string, single: string, label: string) => {
      const href = double ?? single ?? '';
      const shown = label.replace(/<[^>]+>/g, '').trim();
      return !href || shown === href ? shown || href : `${shown} (${href})`;
    })
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr|ul|ol|table|pre|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(ENTITY, (whole, code: string) => decodeEntity(code) ?? whole)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const ENTITY = /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi;

/**
 * Decodes the entities in a field Azure DevOps keeps as Markdown, and changes nothing else. The
 * service sanitises such a field as HTML when it is written: a bare `&`, `<` or `>` is stored as
 * `&amp;`, `&lt;` or `&gt;`, and the web page shows the character. Seen on the live service.
 */
export function decodeEntities(text: string): string {
  return text.replace(ENTITY, (whole, code: string) => decodeEntity(code) ?? whole);
}

function decodeEntity(code: string): string | null {
  if (code.startsWith('#')) {
    const point = code[1]?.toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
    return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : null;
  }
  return ENTITIES[code.toLowerCase()] ?? null;
}
