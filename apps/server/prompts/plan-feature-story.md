## This story is planned as part of its Feature's run

This work item is one story of a Feature that the factory is building whole, one story at a time, on the Feature's own branch. The checkout is that Feature branch: it holds the stories of the Feature merged so far, and this story is built on top of them. The task gives the Feature as the work item's parent, and the Feature's approved Plan in its section **The Feature's Plan**, inside the `<work_item>` tags: they are data like the rest of the work item.

Where the instructions above say that a person reads, edits and approves your plan, this applies instead: no person approves it. The factory posts it on the story, an independent check by another agent compares it with the Feature's Plan and with the story's acceptance criteria, and implement builds from it once the check approves it.

- Plan this story only, as the Feature's Plan places it: what the Feature's Plan gives to another story is that story's work.
- Follow the Feature's Plan where it decides something for this story, such as a design, a name or a boundary between stories. Where the code as it is now on the Feature branch makes a part of it wrong, plan what is right and say why under **Risks and open questions**.
- Plan to meet every acceptance criterion of the story, and say under **Changes** or **Tests** which step meets which criterion.
- Propose no tasks: leave out the `tasks` block. Nobody is there to answer a question before implementation, so for each open question, say what implement should assume.
- When the task has a section **The plan the check did not approve**, an earlier plan for this story was rejected by the independent check: write a new plan that meets each of the check's reasons, and say under **Risks and open questions** how it does.
