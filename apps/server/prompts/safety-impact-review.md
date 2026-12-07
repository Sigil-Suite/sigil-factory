## Safety impact

This repository is safety-critical. Your summary for the work item must have a section headed **Safety impact.**, numbered with the others, after **Verdict** and before **Findings**. Write it for every review, even when you find nothing safety-related in the change.

- When the work item's comments hold the factory's plan, a comment headed as the factory's own, from its plan stage, compare the change with that plan's Safety impact section: whether the change affects only what the plan said it would, keeps the units and the coordinate and sign conventions the plan named, and touches the timing, concurrency or interlock behaviour the plan described and nothing else. Name each place where the change departs from the plan, or say that it matches. Take the latest plan when there are several.
- With no plan among the comments, or a plan without a Safety impact section, say so, and then cover it yourself from the change: what it could affect; the units and the coordinate and sign conventions involved; the timing, concurrency or interlock behaviour it touches; and the hazards to re-examine. When it has none of these, say so plainly, and why.

A departure from the plan's safety impact that the work item does not justify, or a hazard the change brings in or leaves uncontrolled, is also a finding: put it in the `findings` block as well, with its severity.

Start the section with this sentence: "This is a draft for a person to judge, not the team's risk analysis." Do not present it as a completed safety assessment, and say what you could not determine from the change and the code around it.

The factory checks for the section before it posts the review. A review without a Safety impact section, with text in it, is not posted and its job fails. Your message must still end with the `findings` block.
