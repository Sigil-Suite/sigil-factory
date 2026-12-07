# Title

List the most used words in a text

# Description (Markdown)

Repo: Contoso Web

## Why

People who check a text for repetition want the words it uses most, with how often.

## Wanted

- A function `topWords(text, count)` in the module `text-stats` that gives the `count` most
  used words of the text, each with how many times it is used, the most used first.
- Words used as often as each other are in alphabetical order.

## Out of scope

- Leaving out common words such as "the": every word counts.

## Decided

- It splits the text into words with the function the story "Count the words in a text" adds,
  not with a second copy of the rule, so that the two can never disagree. Decided with the
  Feature.

# Acceptance Criteria (Markdown)

- `topWords('b a b c b a', 2)` gives "b" used 3 times, then "a" used 2 times, and nothing else.
- `topWords('The the', 1)` gives "the" used 2 times.
- `topWords('', 3)` is an empty list.
- The tests of `topWords` are in the module's test file, and the repo's verification commands pass.

# Parent

The Feature "Text statistics for the examples"

# Links

- Predecessor: the story "Count the words in a text", whose function this one splits words with
