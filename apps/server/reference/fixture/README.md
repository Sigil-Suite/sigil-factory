# Sigil Factory reference fixture

A small library that Sigil Factory's reference suite runs its stages on. The factory's admin
command (`reference-suite`) pushed it to this repo as its first commit.

Keep this repo for the reference suite and nothing else. The suite checks before every run that
the default branch holds exactly these files, and refuses to run when it does not; it opens pull
requests here and abandons them, and never merges one.

- `lib/tasks.js`: a list of tasks.
- `lib/text.js`: text helpers for task titles.
- `npm test` runs the tests with Node's own test runner. There are no dependencies.
