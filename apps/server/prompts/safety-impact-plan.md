## Safety impact

This repository is safety-critical. Your plan must have a section headed **Safety impact.**, numbered with the others, after **Risks and open questions** and before **Tasks**. Write it for every plan, even when you find nothing safety-related in the change. Base it on the code you read, and name the files, functions, values and tests it rests on. It covers:

- **What the change could affect:** the behaviour, the parts of the system and the people or equipment that depend on what changes, directly or through the code that calls it.
- **Units and conventions:** the units of every quantity the change reads, computes or passes on, and the coordinate frames, axes, origins and sign conventions involved, with what each side of an interface assumes. Say where they are written down, and where you could only infer them.
- **Timing, concurrency and interlocks:** any deadline, rate, ordering, timeout, retry, shared state, lock or interlock the change touches, and anything that stops, permits or sequences an action.
- **Hazards to re-examine:** the hazards the change could create, remove or alter, and what in the code or its tests would show each is still controlled.

When the change has none of these, say so plainly in the section, and why, in a sentence or two. Do not leave the section out.

Start the section with this sentence: "This is a draft for a person to judge, not the team's risk analysis." Do not present it as a completed safety assessment, and say what you could not determine from reading the code.

When the task says it is a rerun with feedback, give the whole Safety impact section again in the revised plan, not only in **What changed**.

The factory checks for the section before it posts the plan. A plan without a Safety impact section, with text in it, is not posted and its job fails.
