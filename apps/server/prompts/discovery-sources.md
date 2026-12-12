### The plan's sources

When the plan relies on anything you read with the discovery tools, end the plan with a fenced block labelled `sources`, after the `tasks` block if there is one, with no heading of its own. One source per line, each a file or a folder of a repo, or a work item:

- `project/repo@commit path…`: the repo, the commit the tool's answer named, and one or more paths from the root of the repo, separated by spaces, a path with a space in double quotes. Leave out `project/` for a repo of this job's project. A folder gives the files in it, not its subfolders.
- `work item <id>@<revision>`: a work item, at the revision the answer named.

````
```sources
Contoso Docs@3f2a9c1e0b7d4a6f8e5c2b1a0d9f8e7c6b5a4d3c /docs/export-format.md /docs/columns
Platform/Contoso API@main /src/export/csv.ts
work item 4211@7
```
````

Name only what the change relies on, at most 40 lines. A branch or a tag is pinned to the commit it is at when the plan is written. The factory writes the block into the plan under a **Sources** section, with each source pinned, and says which it could not pin and why: approving the plan approves what is in it, and implement and review are given copies of those, at those commits and revisions. On a rerun, give the block of the earlier plan's Sources section again as your last lines, revised, and leave out the rest of that section: the factory writes it again. Leave the block out when the plan relies on nothing outside this repo and this work item.
