# Title

Text statistics for the examples

# Description (Markdown)

A few text statistics for whoever uses Contoso Web's examples: how many words and lines a
text has, and which words it uses most. It is the reference Feature of Sigil Factory's live
check of a Feature run, kept small so that one job builds each story.

## Why

A Feature run has to be seen on the real services: a Feature whose stories are small, stand on
their own where they can, and are linked where one needs another, so that the run's Build
order, its Feature branch and its pull request into the default branch can all be watched.

## What the stories share

- The functions go in one new module of their own, `text-stats`, beside the repo's other
  examples, with tests beside it written as the repo's other tests are.
- A word is a run of letters and digits, which may have an apostrophe or a hyphen between two
  of them: "don't" and "well-known" are one word each. Everything else separates words.
  Words are compared in lower case.
- No new dependency.

## Out of scope

- Reading files, or a command line: every function takes the text as a string.

# Acceptance Criteria (Markdown)

- The module `text-stats` exports `countWords`, `topWords` and `countLines`, each with tests.
- The repo's verification commands pass on the Feature branch once every story is merged.

# Stories (child work items, not a field)

1. Count the words in a text. Needs: nothing
2. List the most used words in a text. Needs: 1
3. Count the lines in a text. Needs: nothing
