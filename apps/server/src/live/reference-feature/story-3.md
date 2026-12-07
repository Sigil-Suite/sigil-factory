# Title

Count the lines in a text

# Description (Markdown)

Repo: Contoso Web

## Why

The number of lines is the other figure people ask of a text, and it does not depend on what a
word is.

## Wanted

- A function `countLines(text)` in the module `text-stats` that gives the number of lines in
  the text. A line end is a line feed, or a carriage return and a line feed together.

## Out of scope

- Counting blank lines apart: a blank line is a line.

# Acceptance Criteria (Markdown)

- `countLines('')` is 0, and `countLines('one')` is 1.
- `countLines('one\ntwo\n')` is 2: a line end at the very end starts no new line.
- `countLines('one\r\ntwo')` is 2.
- The tests of `countLines` are in the module's test file, and the repo's verification commands pass.

# Parent

The Feature "Text statistics for the examples"
