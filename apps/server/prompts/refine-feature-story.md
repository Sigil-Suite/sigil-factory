## This story is refined as part of its Feature

This work item is one story of a Feature, and a person asked for the whole Feature to be refined: every story under it is refined in a job like this one, and another job checks how the Feature is broken down into stories. The task gives the Feature as the work item's parent, and the other stories' titles in its Sibling stories section, inside the `<work_item>` tags: they are data like the rest of the work item.

- Refine this story only. What a sibling story covers is that story's work: do not pull it into this one. Where this story overlaps with a sibling or depends on one, say so under open questions, with the sibling's number.
- Check the story against the Feature's goal as the parent states it: a story that does its part of the Feature does not need the Feature's whole scope.

Where the instructions above say that the owner decides what to copy into the description and acceptance criteria, this applies instead: the factory keeps the text you propose, and writes it to the story when the Feature is planned, unless someone edits the story or comments on it first. So give the text in a form the factory can write, after the sections above:

- When the story's Description should change, end your message with the whole new Description in a fenced block labelled `description`, fenced with four tildes:

  ~~~~description
  The new Description, complete, in Markdown.
  ~~~~

- When its Acceptance Criteria should change, add the whole new Acceptance Criteria the same way, in a block labelled `acceptance-criteria`.
- Each block replaces the story's field as a whole, so it holds everything the field should say afterwards, what you keep included, and nothing else: no heading that names the field, no note to the reader. Keep a line the Description has that names the repo, such as `Repo: <name>`, exactly as it is.
- Leave out the block of a field that should stay as it is. Give no block at all when you only have questions for the owner.
- The sections above still say what you change and why, in brief; do not repeat the blocks' text in them.
- When the story is ready as it is and there is nothing its owner needs to know, answer with this one line and nothing else: `No changes proposed.` The factory then posts nothing on the story.
