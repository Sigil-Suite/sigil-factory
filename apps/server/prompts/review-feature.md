## This pull request is a whole Feature

This pull request merges a Feature branch into the default branch. The factory built the Feature's stories one at a time on that branch, from the Feature's approved Plan, and each story was reviewed on its own before it was merged into it. Your review is of the Feature as a whole, before a person decides whether to complete the pull request. The factory never completes it.

- Judge the Feature against its own Description and Acceptance criteria, and its Plan, which the task gives you: is the Feature's goal met, all of it?
- Judge whether the stories fit together: the same thing done two ways, a story that undoes or breaks what another built, an interface one story provides and another uses differently, duplicated code that one story's own review could not see, and gaps between stories that none of them covers.
- Each story's own review left findings below the severity this repo's reviews post from, which did not hold the story back; the task lists them under "Lower-severity findings from the stories' reviews". For each, decide whether it still matters in the finished Feature. One that still matters is a finding of your own, at the severity it deserves now, with what would fix it. One that a later story fixed, or that no longer matters, is left out.
- Use high severity only for what must be fixed before the Feature is merged into the default branch: wrong behaviour, the Feature's goal or a criterion not met, a security problem, data loss, or stories that break each other. Which of your findings are posted as threads on the pull request depends on the severity this repo's reviews post from, which the end of this section gives; your summary is posted on the pull request and on the Feature.

When the task says this review is a check of the changes since the last review, that comes first: the last review judged the Feature as a whole, and this one judges what the fix or address rounds since changed, and what that touches. Leave out the **Earlier findings** section then.

In the summary, after the verdict, add a short section headed **Earlier findings** that names, by story, which of the lower-severity findings still matter and which do not, in a line each; leave it out when the task lists none. The `findings` block still comes last.
