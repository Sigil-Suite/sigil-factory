// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ProjectSettingsView } from '@sigil-factory/shared';
import { useId } from 'react';
import { FACTORY, levelHref, repoStateText, stateText, type Level } from '../settings-levels.js';

/**
 * The levels of the General settings screen as a tree: the whole factory, then each
 * project with its repos under it. Each is a link to its address, so the browser's back
 * and forward buttons move between levels; each leads to the level's Overview. Beside a
 * project or a repo is "off" when it is switched off, or else how many things it sets itself
 * when it sets any, which is also the link's description.
 */
export function LevelPicker({ projects, selected }: { projects: ProjectSettingsView[]; selected: Level }) {
  const id = useId();
  const current = levelHref(selected);
  const entry = (level: Level, name: string, text: string, state?: { id: string; text: string }) => (
    <div className="entry">
      <a href={levelHref(level)} aria-label={name} aria-current={levelHref(level) === current ? 'page' : undefined} aria-describedby={state?.text ? state.id : undefined}>
        {text}
      </a>
      {state && state.text !== '' && (
        <span id={state.id} className="muted">
          {state.text}
        </span>
      )}
    </div>
  );
  return (
    <nav className="card picker" aria-label="Levels">
      <ul>
        <li>{entry(FACTORY, 'Whole factory', 'Whole factory')}</li>
        {projects.map((project, at) => (
          <li key={project.name}>
            {entry({ kind: 'project', project: project.name }, `Project ${project.name}`, project.name, { id: `${id}p${at}`, text: stateText(project) })}
            {project.repos.length > 0 && (
              <ul>
                {project.repos.map((repo, within) => (
                  <li key={repo.name}>{entry({ kind: 'repo', project: project.name, repo: repo.name }, `Repo ${repo.name} in ${project.name}`, repo.name, { id: `${id}p${at}r${within}`, text: repoStateText(repo) })}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}
