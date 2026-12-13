# The work item skill

A Claude skill for the people who write work items for the factory, in
`skills/sigil-factory-work-items` in the factory's repo. With it, Claude does two things:

- **Writes and checks work items.** From your own words it writes a Feature, a story or a
  bug in the shape the factory builds from: the fields, the `Repo:` line, the parent link,
  acceptance criteria that can each be checked, stories sized so that one job can build each,
  and a Feature broken down so that a [Feature run](using-the-factory.md#running-a-whole-feature) can
  build it. Given a work item you already have, it says what is missing.
- **Explains the factory's side.** What each tag does on a story and on a Feature, what the
  tags the factory sets mean, how each approval works, and what to do when a stage has
  stopped.

It helps before the factory sees a work item. [Refine](using-the-factory.md#what-the-factory-writes)
stays the factory's own check, against the repo's code, which the skill does not read.

The skill says nothing about changing the factory's own code: for that it points to
[CLAUDE.md](../CLAUDE.md). An installed factory does not use the skill, so the install
package leaves it out; take it from a checkout of the factory's repo.

## What is in it

| File | What it is |
|---|---|
| `SKILL.md` | When Claude uses the skill, and what it does for each of the two jobs. Written by hand |
| `templates/feature.md`, `templates/story.md`, `templates/bug.md` | The shape of each type, which Claude fills in. Written by hand |
| `reference/*.md` | What the factory does, one topic a file, which Claude reads when a question needs it. **Written from these docs** by `npm run skill:docs`; not edited by hand |

## Installing it

**Claude Code.** Install the `sigil-factory` plugin, which carries the skill and is updated
with each release of the factory:

```sh
claude plugin marketplace add Sigil-Suite/sigil-plugins
claude plugin install sigil-factory@sigil-suite
```

See [The Claude Code plugin](claude-plugin.md) for updating it and where it comes from. Installed
this way, the skill is named `/sigil-factory:sigil-factory-work-items`.

Or copy the whole folder `skills/sigil-factory-work-items`, keeping its name. A skill is a
folder under a `skills` folder that Claude Code reads:

- for one project, `.claude/skills/sigil-factory-work-items` in that project's folder, which
  can be committed so that everyone working in the repo has it;
- for every project of yours, `~/.claude/skills/sigil-factory-work-items`.

```sh
mkdir -p ~/.claude/skills
cp -r skills/sigil-factory-work-items ~/.claude/skills/
```

Start a new session afterwards. In a checkout of the factory's own repo, tell Claude to read
`skills/sigil-factory-work-items/SKILL.md`, or copy the folder as above.

**claude.ai.** Skills are uploaded as a zip file under Settings, where skills are switched
on. Zip the folder so that the zip holds `sigil-factory-work-items/SKILL.md`, not the files
alone:

```sh
cd skills && zip -r sigil-factory-work-items.zip sigil-factory-work-items
```

**The steps for claude.ai were not tried here**: they are written from how skills are
described to work, and the names of the settings may differ. Copying the folder into Claude
Code was not tried either, beyond checking that the folder has the shape a skill must have
(`npm run lint` checks that; see below). Installing the plugin was tried: see
[live-checks.md](live-checks.md).

## Using it

Ask in your own words; Claude picks the skill up when the question is about a work item for
the factory. For example:

- "Write a story for the Contoso Web repo: the orders list needs a CSV export."
- "Here is a bug report from a customer. File it for the factory."
- "Break this Feature down into stories a Feature run can build."
- "Check work item 412: is it ready for the factory?"
- "What does `factory:awaiting-review` mean, and what do I do now?"
- "Implement did not start on my story. Why?"

Claude gives a work item as its fields, each ready to paste into Azure DevOps: the Title,
the Description and the Acceptance Criteria as Markdown, and for a bug the Repro Steps. The
skill does not reach Azure DevOps itself. Where your session has a tool that does, Claude
can read a work item to check it or create one with it, and the skill tells it to ask before
it creates or changes anything and never to add a trigger tag unless you ask: a tag starts a
job.

## Keeping it in step with the docs

The files in `reference/` are sections of [using-the-factory.md](using-the-factory.md),
found by their headings and written out one topic a file. So the skill and the docs cannot
say different things:

- After changing a section the skill is written from, run `npm run skill:docs` and commit
  the files it writes. `npm run lint` fails when they are not what would be written.
- Which sections go into which file is the list `SKILL_REFERENCE` in
  `apps/server/src/skill/skill-reference.ts`. A section is found by the words of its
  heading, whatever its level, and taken with its subsections. A heading in that list that
  the docs no longer have, or have twice, fails `npm run skill:docs` and lint, naming the
  heading and the file: put the heading back, or change the list. To add a topic, add an
  entry to the list and a link to its file in `SKILL.md`.
- The plugin's other two skills, [setup and admin](claude-plugin.md#the-setup-and-admin-skills),
  are written the same way from their own lists, `SETUP_REFERENCE` and `ADMIN_REFERENCE`;
  `PLUGIN_SKILLS` in the same file names every skill and its list, and lint fails for a folder
  of `skills` that is not on it. A section can be given a `title` of its own, for a heading
  that several pages have, such as each playbook's "First sign-in": one file with the same
  heading twice fails, since a link would lead only to the first.
- A screenshot on a line of its own in those sections is left out of the reference: the
  skill holds no images, and the words beside each picture say what it shows.
- A heading about Feature runs can be in the list before its section is written, named in
  `NOT_WRITTEN_YET` in the same file. A heading on that list that is missing is only warned
  about, and the reference file says that the docs do not cover it yet. Once the section is
  written under that heading, `npm run skill:docs` takes it in; take the heading off
  `NOT_WRITTEN_YET` then, so that losing it again is an error. The list is empty since
  "Running a whole Feature" was written (story 683), which `reference/feature-runs.md` is
  written from.
- A link in a section to another section the skill has is written as a link to that file;
  a link to anything else is written as the path of the docs page, since the rest of the
  docs is not in the skill.
- Lint also checks the hand-written files against what the skill teaches
  (`apps/server/src/skill/skill-check.ts`): that `SKILL.md` has its name and description,
  links to every file of the skill and points to `CLAUDE.md`; that the story template names
  the repo in its Description and the bug template in its Repro Steps, as the factory's own
  reader of the repo line finds it, and the Feature template names none; that the templates
  write their placeholders in braces; and that every `factory:` tag the hand-written files
  name is one the reference files name. The same holds for each skill of the plugin, the
  templates aside, and so does one more check: every admin command a hand-written file runs
  in its code (the word after `sigil-factory`) and every option it gives (`--deadline`) is in
  the code of the skill's reference files, so a skill cannot teach a command or an option
  the docs do not have.
