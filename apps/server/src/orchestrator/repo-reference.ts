// @coverage pure
// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
/**
 * Finds which repo a work item is for, from its text. The Description is the one place most
 * work item types have, whatever the organization's tags, area paths or boards look like.
 * A Bug filed through the Scrum process's form has no Description box, so its Repro Steps are
 * read when the Description names no repo (`findWorkItemRepo`).
 *
 * Two forms are recognised, in this order:
 *
 * 1. A labelled line: `Repo: Contoso Web` (also `Repository:`, any case, optionally
 *    bold, in a list, or with the name in backticks or as a Markdown link). The space after
 *    the colon may be a non-breaking one, as the rich-text editor writes it (`&nbsp;`).
 * 2. An Azure DevOps repo link anywhere in the text: `https://.../_git/Contoso%20Web`.
 *
 * Returns the repo name as written, or null when the text names no repo.
 */
export function findRepoReference(description: string): string | null {
  for (const line of description.split(/\r?\n/)) {
    const labelled = /^[\s>*_#-]*(?:target\s+)?repo(?:sitory)?[\s*_]*[:：][\s*_]*(.+)$/i.exec(line);
    if (labelled) {
      const name = cleanName(labelled[1]!);
      if (name) {
        return name;
      }
    }
  }
  return repoFromUrl(description);
}

/** The field of a work item that named its repo, as the factory's comments call it. */
export type RepoField = 'description' | 'Repro Steps';

/**
 * The repo a work item names, and where: in its Description, or, when that names none, in its
 * Repro Steps. Whatever the work item's type is called, so that it does not depend on the
 * process. Both are plain text here (`ado/html.ts`). Null when neither names a repo.
 */
export function findWorkItemRepo(item: { description: string; reproSteps?: string }): { name: string; field: RepoField } | null {
  const inDescription = findRepoReference(item.description);
  if (inDescription) {
    return { name: inDescription, field: 'description' };
  }
  const inReproSteps = findRepoReference(item.reproSteps ?? '');
  return inReproSteps ? { name: inReproSteps, field: 'Repro Steps' } : null;
}

/** Where a refusal says the repo it could not use was named: "the description names", or "the Repro Steps name". */
export function namedIn(field: RepoField): string {
  return field === 'description' ? 'the description names' : 'the Repro Steps name';
}

/** The repo name in an Azure DevOps repo address: the path segment after `/_git/`. */
function repoFromUrl(text: string): string | null {
  const match = /\/_git\/([^\s/?#)\]"'<>]+)/.exec(text);
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]!).trim() || null;
  } catch {
    return match[1]!.trim() || null;
  }
}

function cleanName(value: string): string | null {
  const fromUrl = repoFromUrl(value);
  if (fromUrl) {
    return fromUrl;
  }
  // `[Contoso Web](https://example.com/elsewhere)`: the link text is the name.
  const linkText = /^\s*\[([^\]]+)\]\([^)]*\)/.exec(value);
  const name = (linkText ? linkText[1]! : value)
    .trim()
    .replace(/^[`"'*_]+|[`"'*_.,;]+$/g, '')
    .trim();
  return name.length > 0 ? name : null;
}
