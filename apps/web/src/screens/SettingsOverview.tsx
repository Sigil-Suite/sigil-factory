// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import type { ProjectSettingsView } from '@sigil-factory/shared';
import { Titled } from '../ui.js';
import { levelHref, MISSING_REPO, NO_VERIFICATION_WARNING, notes, ownSettings, publishesUnchecked, reposSwitchedOn } from '../settings-levels.js';

const onOff = (on: boolean) => (on ? 'On' : 'Off');

/** Every project at a glance, on the whole factory's pane. Nothing is changed here: a project's name leads to its own pane. */
export function ProjectsOverview({ projects }: { projects: ProjectSettingsView[] }) {
  return (
    <section className="card stack" aria-label="Projects">
      <Titled title="Projects" about="Select a project to switch it on or off, and to see its repos and what it sets for itself." />
      {projects.length === 0 ? (
        <p className="muted">No projects yet. Refresh from Azure DevOps to list them.</p>
      ) : (
        <div className="scroll">
          <table className="t">
            <thead>
              <tr>
                <th scope="col">Project</th>
                <th scope="col">Watched</th>
                <th scope="col">Repos switched on</th>
                <th scope="col">Guidance</th>
                <th scope="col">Own settings</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((project) => (
                <tr key={project.name}>
                  <td>
                    <a href={levelHref({ kind: 'project', project: project.name })}>{project.name}</a>
                  </td>
                  <td>{onOff(project.enabled)}</td>
                  <td>{reposSwitchedOn(project)}</td>
                  <td className="muted">{notes(project.guidance)}</td>
                  <td className="muted">{ownSettings(project.overrides, 'the factory')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A repo's commands in a cell, line by line. `warning` is said in place of "None", for a repo that is on and has no verification commands. */
const Commands = ({ commands, warning }: { commands: string[]; warning?: string }) =>
  warning ? (
    <td>
      <span role="note" className="warning">
        {warning}
      </span>
    </td>
  ) : (
    <td className={commands.length ? 'mono pre' : 'muted pre'}>
      {commands.length ? commands.join('\n') : 'None'}
    </td>
  );

/** A project's repos at a glance, on the project's pane. Nothing is changed here: a repo's name leads to its own pane. */
export function ReposOverview({ project }: { project: ProjectSettingsView }) {
  return (
    <section className="card stack" aria-label="Repos">
      <Titled title="Repos" about="Select a repo to switch it on or off and to edit its commands, guidance and settings." />
      <div className="scroll">
        <table className="t">
          <thead>
            <tr>
              <th scope="col">Repo</th>
              <th scope="col">Factory may work here</th>
              <th scope="col">Setup commands</th>
              <th scope="col">Verification commands</th>
              <th scope="col">Warm-up</th>
              <th scope="col">Guidance</th>
              <th scope="col">Own settings</th>
            </tr>
          </thead>
          <tbody>
            {project.repos.map((repo) => (
              <tr key={repo.name}>
                <td>
                  <a href={levelHref({ kind: 'repo', project: project.name, repo: repo.name })}>{repo.name}</a>
                  {repo.missingSince !== null && <p className="warning">{MISSING_REPO}</p>}
                </td>
                <td>{onOff(repo.enabled)}</td>
                <Commands commands={repo.setupCommands} />
                <Commands commands={repo.verifyCommands} warning={publishesUnchecked(repo) ? NO_VERIFICATION_WARNING : undefined} />
                <Commands commands={repo.warmUp.commands} />
                <td className="muted">{notes(repo.guidance)}</td>
                <td className="muted">{ownSettings(repo.overrides, 'the project')}</td>
              </tr>
            ))}
            {project.repos.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  No repos found in this project.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
