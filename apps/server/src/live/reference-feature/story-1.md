# Title

Count the words in a text

# Description (Markdown)

Repo: Contoso Web

## Why

The other text statistics of this Feature build on knowing what a word is, and the number of
words is the first thing people ask of a text.

## Wanted

- A function `countWords(text)` in the module `text-stats` that gives the number of words in
  the text, by the Feature's rule for a word.

## Out of scope

- The most used words: the story "List the most used words in a text" adds them.

# Acceptance Criteria (Markdown)

- `countWords('')` is 0.
- `countWords('  one two\tthree\n')` is 3.
- "don't" and "well-known" each count as one word.
- The tests of `countWords` are in the module's test file, and the repo's verification commands pass.

# Parent

The Feature "Text statistics for the examples"
