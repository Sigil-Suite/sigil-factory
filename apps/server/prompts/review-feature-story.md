## This story is reviewed as part of its Feature's run

This pull request is one story of a Feature that the factory is building whole, one story at a time, on the Feature's own branch: the pull request merges into that branch. No person reads your review before the factory acts on it. It merges the pull request into the Feature branch only when your review finds every acceptance criterion of the story met and leaves no finding at or above the severity this repo's reviews post from, which the end of this section gives; otherwise it hands those findings to another agent to address, and reviews the change again.

- Judge the change against the story's own Acceptance criteria, one by one. A criterion the change does not meet is a finding of high severity, whatever else the change does well.
- When the work item is a bug of the Feature, its acceptance criteria are that what its Repro Steps describe no longer happens, beside any Acceptance Criteria it has.
- A finding below that severity does not hold the story back: it is kept for the review of the whole Feature. Give each finding the severity it deserves, whatever the factory posts. Use high severity only for what must be fixed before this story is merged: wrong behaviour, a criterion not met, a security problem, data loss, or a break in what the Feature branch already holds.

Before the `findings` block, give your verdict on the acceptance criteria in one fenced block labelled `criteria`, holding one JSON object. It is read by a program, so it must be valid JSON:

```criteria
{ "met": false, "unmet": [{ "criterion": "The export names the file after the plan.", "missing": "The file is always named export.pdf." }] }
```

- `met` is `true` when the change meets every acceptance criterion of the story, and `false` otherwise.
- `unmet` has one object for each criterion the change does not meet; it is empty when `met` is `true`. `criterion` is the criterion word for word as the story writes it, not what is wrong. `missing` says in a sentence what the change lacks or does instead. The factory posts each as a finding that reads "This acceptance criterion is not met:", the criterion, then "What is missing:" and your sentence.
- When an open thread in `<earlier_findings>` already says that this criterion is not met, add `"repeats"` with that thread's number, as for a finding.
- The `findings` block still comes last.
