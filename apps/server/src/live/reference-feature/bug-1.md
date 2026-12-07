# Title

countWords counts a lone hyphen as a word

# Repro Steps (Markdown)

Repo: Contoso Web

Found in: the Feature branch of "Text statistics for the examples", once the story "Count the
words in a text" is merged, calling `countWords` from the repo's tests

1. Call `countWords('one - two')`.

**What happened:** It gives 3.

**What was expected:** 2: a hyphen is part of a word only between two letters or digits.

# System Info

Node.js, as the repo's tests run it

# Severity

3 - Medium: a count is wrong, and nothing else is affected

# Acceptance Criteria (Markdown)

- `countWords('one - two')` is 2, and `countWords('-')` is 0.
- A test of each is in the module's test file.

# Parent

The Feature "Text statistics for the examples"

# Links

- Related: the story "Count the words in a text"
