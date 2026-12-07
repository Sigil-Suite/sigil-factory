// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { templateFields } from '../skill/skill-check.js';
import { namedRepo, readReferenceFeature, REFERENCE_FEATURE_FOLDER, type ReferenceFeature } from './reference-feature.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const folder = path.join(here, REFERENCE_FEATURE_FOLDER);
const templates = path.join(here, '..', '..', '..', '..', 'skills', 'sigil-factory-work-items', 'templates');
const files = Object.fromEntries(fs.readdirSync(folder).map((file) => [file, fs.readFileSync(path.join(folder, file), 'utf8')]));
const reference = (): ReferenceFeature => {
  const result = readReferenceFeature(files);
  if ('problems' in result) {
    throw new Error(result.problems.join('\n'));
  }
  return result.feature;
};

describe('the reference Feature for Contoso Web, as filed by the live check', () => {
  it('is a Feature with three stories and one bug, all naming Contoso Web where the factory reads it', () => {
    const feature = reference();
    expect(Object.keys(files).sort()).toEqual(['bug-1.md', 'feature.md', 'story-1.md', 'story-2.md', 'story-3.md']);
    expect(feature.stories).toHaveLength(3);
    expect(namedRepo(feature)).toBe('Contoso Web');
  });

  it('has one story that needs another by a Predecessor link, and one that needs nothing after it, so the Build order is exercised', () => {
    const feature = reference();
    expect(feature.stories.map((story) => story.needs)).toEqual([[], [1], []]);
    expect(templateFields(files['story-2.md']!)['Links']).toContain('Predecessor: the story "Count the words in a text"');
  });

  it("is written with the skill's templates: every heading of each file is one of its template's", () => {
    const template = (name: string) => Object.keys(templateFields(fs.readFileSync(path.join(templates, name), 'utf8')));
    for (const [file, text] of Object.entries(files)) {
      const own = template(file === 'feature.md' ? 'feature.md' : file.startsWith('bug') ? 'bug.md' : 'story.md');
      expect(Object.keys(templateFields(text)).filter((heading) => !own.includes(heading)), file).toEqual([]);
    }
  });
});
