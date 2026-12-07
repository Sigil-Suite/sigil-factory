A Feature for a Feature run of Sigil Factory, with the stories under it. Each first-level
heading below is a field of the Feature, except the last, which lists the child work items to
write. Fill in every `{placeholder}`, and leave out a part that has nothing to say. The
Feature itself names no repo: a Feature run reads the repo from the Feature's stories, which
must all be for one repo.

# Title

{What the Feature gives its users, in a few words}

# Description (Markdown)

{One paragraph: what the Feature is, for whom.}

## Why

{The problem, and who has it.}

## What the stories share

- {A design decision, a constraint or a convention that every story must follow}
- {...}

## Out of scope

- {What the Feature does not do, and where that is done instead}

# Acceptance Criteria (Markdown)

- {What is true of the whole Feature once every story has merged, as one thing that can be checked}
- {...}

# Stories (child work items, not a field)

Write each with `templates/story.md`, and a bug with `templates/bug.md`. Every one has this
Feature as its Parent and names the same repo.

1. {Story title}. Needs: {the number in this list of a story that must be built first, added as a Predecessor link, or "nothing"}
2. {...}
