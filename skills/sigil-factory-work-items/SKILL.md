---
name: sigil-factory-work-items
description: Writes and checks Azure DevOps work items (Features, user stories and bugs) in the shape Sigil Factory builds from, and explains the factory's side of a work item. Use when someone is writing, breaking down, filing or reviewing a work item that the factory will work on, asks what one of the factory's tags (factory:plan and the rest) does or means, how a plan or a pull request is approved, how a Feature run works, or why the factory stopped, refused or is waiting on a work item.
---

# Work items for Sigil Factory

Sigil Factory is a software factory for Azure DevOps. A person adds a tag such as
`factory:plan` to a work item, and the factory runs that stage on it with an agent: it reads
the work item, works in the repo the work item names, and answers on the work item. The
factory builds from what the work item says, so a work item has to say it.

This skill does two jobs, and one is as much its purpose as the other:

- **Authoring**: write a Feature, a story or a bug from a person's own words, or check one
  that exists.
- **Explaining**: say what a tag does, what the factory's own tags mean, how an approval
  works, and what to do when a stage has stopped.

## Where the facts are

The files in `reference/` are written from the factory's docs and are the only source for
what the factory does. Read the one a task needs before answering; do not answer from
memory or from this page alone.

| Read | For |
|---|---|
| [reference/writing-work-items.md](reference/writing-work-items.md) | What a Feature, a story and a bug must say, and how a work item names its repo. Read it before any authoring or checking |
| [reference/tags.md](reference/tags.md) | The tags people add and what each stage does, needs and changes; `factory:auto`; `factory:allow-dependencies`; the tags the factory sets and what each means; the State it changes |
| [reference/approvals.md](reference/approvals.md) | Approving a plan and the Plan work item; who may start jobs; who reviews the pull request; safety-critical repos |
| [reference/stopped.md](reference/stopped.md) | A refused tag, a failed stage, a work item that waits, a result to revise; limits and a paused queue |
| [reference/what-a-stage-reads.md](reference/what-a-stage-reads.md) | What a stage is given from the parent, from related work items and from design files; what refine, review, implement and triage post |
| [reference/feature-runs.md](reference/feature-runs.md) | Running a whole Feature, from the first tag to the completed pull request: what each tag does on a Feature, the four points where a person decides, the Build order and the Predecessor links it keeps to, the Feature branch, bugs and stuck stories during a run, a stopped run, States and owners, cost and settings |

Rules for every answer:

- Say only what the reference says. Where it says a thing is not built, not written yet or
  not checked against the live service, say that too.
- When the reference does not answer a question, say so, and name the page of the factory's
  docs to look in when a file gives one. Do not fill the gap with a guess.
- Quote a tag exactly, in backticks.

## Authoring: writing a work item

1. **Find out what is wanted**, from the person's own words. You need: the type (Feature,
   story or bug); the repo; the parent, if there is one; why it is wanted and for whom; what
   is wanted; how someone would check that it is done. Ask for what is missing in one short
   list. Never invent a repo's name, a work item's number, a version or a criterion the
   person did not imply: leave the placeholder in braces and say what is still to fill in.
2. **Read** [reference/writing-work-items.md](reference/writing-work-items.md).
3. **Fill in the template** for the type:
   [templates/story.md](templates/story.md), [templates/bug.md](templates/bug.md) or
   [templates/feature.md](templates/feature.md). Keep the person's meaning and their words
   for the product; tighten, and do not add scope. Leave out a part that has nothing to say.
4. **Check it** with the list under "Checking a work item" below, and fix what fails.
5. **Give the result field by field**: the Title, then each field as a block of Markdown
   ready to paste, then the Parent and the links to add. After it, list what you assumed and
   what the person still has to supply.

Keep to these while writing:

- Plain words and short sentences. Write the behaviour a person would see, not the steps to
  build it, unless the person says a decision has been made.
- Acceptance criteria are a list. Each one is a single thing that a person or a test can
  see to be true or false.
- A placeholder is written in braces, `{like this}`. Azure DevOps drops text in angle
  brackets from a work item's fields.
- One story is one pull request's worth: one job builds it. Offer a split when it is more,
  and say where you would cut.
- A Feature for a Feature run: stories in one repo, each standing on its own, with a
  Predecessor link where one needs another, and what they share written once on the
  Feature. Read [reference/feature-runs.md](reference/feature-runs.md) first.

**Tags.** Do not put a trigger tag (`factory:refine`, `factory:plan`, `factory:implement`
and the others in [reference/tags.md](reference/tags.md)) on a work item unless the person
asks for it: a tag starts a job, which costs money and may open a pull request. Say which
tag would be the next step, and let the person add it. Never add one of the tags the factory
sets itself.

**Creating it in Azure DevOps.** This skill has no access to Azure DevOps. Where the session
has a tool that does, show the work item first and create or change it only once the person
has agreed. Keep the Description and the Acceptance Criteria as Markdown, set the Parent
link, and read the work item back to see that nothing was dropped.

## Authoring: checking a work item

Read the work item (ask for its fields when you cannot read it), then go through this list
and say what is missing, most important first. For each gap give the wording you would
add. Do not rewrite what is already good, and do not repeat it back.

- The Description says why, for whom and what is wanted, in plain words, and what is out of
  scope where that could be doubted.
- The repo is named where the factory reads it: a `Repo:` line in the Description, or for a
  bug in the Repro Steps. A Feature for a Feature run names none itself.
- The Acceptance Criteria are a list, and each item can be checked on its own.
- The Description and the Acceptance Criteria are Markdown, and nothing in angle brackets
  has gone missing.
- It has its Parent, and a link to each work item it depends on.
- A story is small enough for one job. A bug's Repro Steps start with where it was found,
  and give the steps, what happened and what was expected.
- A Feature for a Feature run: its stories are its children, in one repo, each standing on
  its own, with Predecessor links where one needs another.
- Nothing on it is written as an order to the agent: the factory gives a work item to a
  stage as data.

This is a check before the factory sees the work item. The factory's own check is its
refine stage (`factory:refine`), which reads the repo's code as well; this skill does not
replace it, and cannot say what the code holds.

## Explaining

Find the file in the table above, read the section, and answer from it:

- **What a tag does, on a story or on a Feature**: [reference/tags.md](reference/tags.md)
  for a story or a bug; [reference/feature-runs.md](reference/feature-runs.md) for the same
  tag on a Feature, where it asks for a phase of a Feature run.
- **What a tag the factory set means**: the table of them in
  [reference/tags.md](reference/tags.md).
- **A stage stopped, was refused, or the work item just waits**:
  [reference/stopped.md](reference/stopped.md). Ask for the factory's newest comment on the
  work item and its tags: the comment says what happened, and the file says what to do.
- **How an approval works**: [reference/approvals.md](reference/approvals.md), for the plan
  (a person moves the Plan work item to Approved), who may approve, and who is asked to
  review the pull request the factory opens.
- **What the agent was given, or what a stage posts**:
  [reference/what-a-stage-reads.md](reference/what-a-stage-reads.md).

Answer the question asked, in a few sentences, with the next step the person can take.
Give the rule's exceptions only when they apply to what the person described.

## Changing the factory itself

This skill is about work items for the factory to build in other repos. The rules for
changing Sigil Factory's own code, tests and docs are in `CLAUDE.md` at the root of the
factory's repo: read that file, and follow it, when the task is a change to the factory.
They are not repeated here.

The files in `reference/` are written by `npm run skill:docs` in the factory's repo. Do not
edit them: change the docs they are written from, and run the command.
