// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { htmlToText } from '../ado/html.js';
import { findRepoReference, findWorkItemRepo, namedIn } from './repo-reference.js';

/** The Repro Steps of Bug 413, filed through the Scrum process's form, exactly as Azure DevOps returned them on 30 November 2026. */
const BUG_413_REPRO_STEPS =
  '<div>Repo:&nbsp;Contoso Web </div><div><br> </div><div>Reload the page, and occasionally the Test button has remnant pixels after the animation: </div><div><img src="https://dev.azure.com/example/3f2a9c4e-5b71-4d08-9e6a-1c7d2b8f0a45/_apis/wit/attachments/8b2d6f40-4e1a-4c95-9d3b-7a0e5c1f2d68?fileName=image.png" alt=Image><br> </div>';

describe('findRepoReference', () => {
  it.each([
    ['a plain labelled line', 'Add export.\n\nRepo: Contoso Web\n\nMore text.', 'Contoso Web'],
    ['the long label, any case', 'REPOSITORY: Contoso Web', 'Contoso Web'],
    ['"Target repo"', 'Target repo: Contoso Web', 'Contoso Web'],
    ['a bold label', '**Repo:** Contoso Web', 'Contoso Web'],
    ['a bold label with the colon outside', '**Repo**: Contoso Web', 'Contoso Web'],
    ['a list item', '- Repo: Contoso Web', 'Contoso Web'],
    ['a name in backticks', 'Repo: `Contoso Web`.', 'Contoso Web'],
    ['a quoted name', 'Repo: "Contoso Web"', 'Contoso Web'],
    ['a Markdown link to the repo', 'Repo: [the sandbox](https://dev.azure.com/org/Contoso%20Labs/_git/Contoso%20Web)', 'Contoso Web'],
    ['a Markdown link elsewhere', 'Repo: [Contoso Web](https://example.com/wiki)', 'Contoso Web'],
    ['a bare repo address', 'Repo: https://dev.azure.com/org/Contoso%20Labs/_git/Contoso%20Web?path=/src', 'Contoso Web'],
    ['a repo address in running text', 'See https://dev.azure.com/org/P/_git/contoso-web/pullrequest/7 for context.', 'contoso-web'],
    ['a full-width colon', 'Repo：Contoso Web', 'Contoso Web'],
    ['Windows line endings', 'Intro\r\nRepo: Contoso Web\r\nOutro', 'Contoso Web'],
    ['a repo address that is not valid percent-encoding, as written', 'See https://dev.azure.com/org/P/_git/Sigil%ZZ', 'Sigil%ZZ'],
  ])('reads %s', (_name, description, expected) => {
    expect(findRepoReference(description)).toBe(expected);
  });

  it('prefers the labelled line over a link elsewhere in the text', () => {
    const description = 'Related: https://dev.azure.com/org/P/_git/Other\nRepo: Contoso Web';

    expect(findRepoReference(description)).toBe('Contoso Web');
  });

  it.each([
    ['an empty description', ''],
    ['no reference at all', 'As a user I want an export button.'],
    ['the word repo in a sentence', 'This touches the repo layout and the repository settings page.'],
    ['a label with nothing after it', 'Repo:\nNext line'],
    ['a label that is part of another word', 'Monorepo: yes'],
    ['a repo address whose name is only a space', 'See https://dev.azure.com/org/P/_git/%20'],
    ['a label with only quotes after it', 'Repo: ""'],
  ])('finds nothing in %s', (_name, description) => {
    expect(findRepoReference(description)).toBeNull();
  });

  it('reads a label followed by a non-breaking space, as the rich-text editor writes one', () => {
    expect(findRepoReference('Repo: Contoso Web ')).toBe('Contoso Web');
  });
});

describe('findWorkItemRepo', () => {
  it('reads the repo from the Repro Steps of a Bug whose description is empty: Bug 413 as filed', () => {
    expect(findWorkItemRepo({ description: htmlToText(''), reproSteps: htmlToText(BUG_413_REPRO_STEPS) })).toEqual({ name: 'Contoso Web', field: 'Repro Steps' });
  });

  it('prefers the description over the Repro Steps when both name a repo', () => {
    expect(findWorkItemRepo({ description: 'Repo: Sigil Reference', reproSteps: 'Repo: Contoso Web' })).toEqual({ name: 'Sigil Reference', field: 'description' });
  });

  it('reads the Repro Steps whatever the type is, when the description names no repo', () => {
    expect(findWorkItemRepo({ description: 'Something is wrong.', reproSteps: '1. Open https://dev.azure.com/org/P/_git/contoso-web' })).toEqual({ name: 'contoso-web', field: 'Repro Steps' });
  });

  it('finds nothing when neither names a repo, or there are no Repro Steps', () => {
    expect(findWorkItemRepo({ description: 'Something is wrong.', reproSteps: '1. Open the page.' })).toBeNull();
    expect(findWorkItemRepo({ description: '' })).toBeNull();
  });
});

describe('namedIn', () => {
  it('says where the repo was named', () => {
    expect(namedIn('description')).toBe('the description names');
    expect(namedIn('Repro Steps')).toBe('the Repro Steps name');
  });
});
