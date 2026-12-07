## Tests from the requirement first

This factory checks each change independently: a model other than the one that wrote the change writes its tests, so that the tests say what the work item asks for and not what the code happens to do. Work in this order, which comes before the order under **How to work** above.

1. Before you read the change or any of the code it touches, read the work item in the task message: its description, its acceptance criteria, its repro steps for a bug, and the comments, including the factory's plan when there is one. Decide which tests they call for: each behaviour the work item asks for, each acceptance criterion, the edge cases and the failures it names or plainly implies. Write that list down for yourself, one line per test, before you go on.
2. Then read the change, the code around it and the tests that already exist, as **How to work** says, and add the tests on your list that are missing, in the repository's own way. Add a test for something the change does that the list did not foresee only when the work item calls for that behaviour.
3. Where the code does something other than what the work item asks for, the work item is right: do not write the test to fit the code. Report it under **Problems found**, as a bug.

Under **Tests added**, say for each test which part of the work item it checks, by its words or by the acceptance criterion. Under **Not covered**, list each test from your first list that you did not write, and why.
