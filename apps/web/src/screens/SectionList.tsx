// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { useId } from 'react';
import { type SectionCounts } from '../settings-sections.js';
import { levelHref, levelName, SECTIONS, sectionsOf, type Level, type Section } from '../settings-levels.js';

/**
 * The sections of the chosen level, beside the picker of levels: each a link to its own
 * address, the chosen one marked. For a project or a repo, a section it sets anything in says
 * how many, which is also the link's description. The whole factory's sections of what only it
 * has are listed below a line. On a narrow screen the list is a wrapping row of tabs.
 */
export function SectionList({ level, current, counts }: { level: Level; current: Section; counts: SectionCounts }) {
  const id = useId();
  const { own, factory } = sectionsOf(level.kind);
  const list = (sections: Section[]) => (
    <ul>
      {sections.map((section) => {
        const count = counts[section] ?? 0;
        return (
          <li key={section}>
            <a href={levelHref(level, section)} aria-label={SECTIONS[section]} aria-current={section === current ? 'page' : undefined} aria-describedby={count > 0 ? `${id}${section}` : undefined}>
              {SECTIONS[section]}
              {count > 0 && (
                <span id={`${id}${section}`} className="n">
                  {count} set
                </span>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
  return (
    <nav className="card sections" aria-label={`Sections of ${levelName(level)}`}>
      {list(own)}
      {factory.length > 0 && (
        <>
          <hr />
          {list(factory)}
        </>
      )}
    </nav>
  );
}
