# Plans as work items

The plan stage writes its implementation plan into a work item of its own: a **Plan**, a
child of the work item it plans. People read and edit the plan there, in Azure DevOps, and
approve it by moving it to **Approved**. Implement then starts by itself and builds from the
plan as it was approved. Every revision of the Plan is kept by Azure DevOps, so the history
shows who wrote, edited and approved each one, and when. The record of a change holds that
history (see [the record of a change](../using-the-factory.md#the-record-of-a-change)).

Azure DevOps has no Plan type out of the box. This page says how to add one to a project's
process, how approval works once it is there, and what happens in a project without it.
What the factory does with a plan, step by step, is in
[Using the factory](../using-the-factory.md#plan-approval).

## What you need

- To be a **Project Collection Administrator** of the organization, or to have been given
  "Create process", "Edit process" and "Delete field from organization" on processes. Only
  they can change a process.
- A project whose process is an **inherited** process. A project on one of the system
  processes (Agile, Scrum, Basic, CMMI) is moved onto an inherited process made from it;
  the steps below do that. A project on a hosted XML process cannot have the type added this
  way, and its plans go into a Task (see [Without a Plan type](#without-a-plan-type)).

## Add the Plan type in the web UI

These steps are once per organization and process. Every project on the process then has
the type.

1. **Make an inherited process**, unless the project is already on one.
   Organization settings > Boards > Process. Open the **...** menu of the system process
   the project uses (Agile, for example) and choose **Create inherited process**. Name it,
   for example "Agile with Plans".
2. **Add the work item type.** Open the inherited process, and choose **New work item
   type**. Name it `Plan` (the name the setting `plan-work-item-type` gives; see
   [Settings](#settings)). Give it a description, the icon of a list and the colour
   `#5C2D91`, or any you like.
3. **Give it its three states.** On the type's **States** page, add:

   | State | Category | Colour |
   |---|---|---|
   | Draft | Proposed | `#B2B2B2` |
   | Approved | In Progress | `#339947` |
   | Superseded | Completed | `#7A7A7A` |

   The names must be exactly these: the factory creates a plan in Draft, starts implement
   when it is Approved, and moves a plan it replaces to Superseded. A state's category
   decides its column on a board and its order.
4. **Remove the states it started with.** A new type starts with New, Active and Closed
   (Resolved in some processes). Remove each from the States page. A plan is created in the
   type's first state, which must be Draft.
5. **Move the project onto the process.** Organization settings > Boards > Process > the
   system process the project uses (Agile) > **Projects**. Open the **...** menu of the
   project, choose **Change process**, and choose the inherited process. Only the web UI
   does this: Microsoft documents no REST API or command line way.

### Optionally: who may approve

The factory checks the approver itself: implement starts only when the person who moved the
Plan to Approved is on the list of people allowed to start jobs for the repo (Settings, Who
may start jobs). An approval by anyone else is refused with a comment naming them.

To stop other people from moving a Plan to Approved at all, add a rule to the type in the
process: on the type's **Rules** page, choose **New rule**, the condition **A work item
state moved from** Draft **to** Approved, and the action **Restrict the transition based on
user or group membership**, with the group of the people who approve plans. Azure DevOps
then refuses the move for anyone else.

## Or add it with the admin command

The admin command makes the same inherited process, type and states through the Work Item
Tracking Process REST API, with the factory's own Azure DevOps credential, which must be an
organization administrator's:

```sh
factory create-plan-type --base Agile
factory create-plan-type --base Agile --yes
```

Without `--yes` it says what it would make and changes nothing. `--name` gives the process a
name of its own; without it, it is "Agile with Plans" (the base, then "with Plans"). Run
again, it makes only what is missing, and says "Already there" when nothing is. It removes
only the states a new type starts with (New, Active, Resolved, Closed), and leaves any other
state alone. It ends with step 5 above, which only the web UI does. See
[the admin command](../admin-command.md#create-plan-type).

## Check it

- The **Health** screen's "Plans as work items" card lists each project that is switched
  on, with where its plans go: **In a Plan**, **In a Task**, **Refused** or **Not known**,
  and why. It is checked when the factory starts, and again when the screen is opened, at
  most every ten minutes.
- Add `factory:plan` to a work item. When the plan stage is done, a Plan named
  "Plan: <title>" is a child of the work item, in Draft, and the comment on the work item
  says "The implementation plan is in Plan #<id> (Draft)", with a link.

## Approving a plan

1. **Read and edit the plan** in the Plan. Its Description is kept as Markdown. Each save
   is a revision.
2. **To have it rewritten**, say what to change in a comment, on the Plan or on the work
   item, and add `factory:plan` to the work item. A Draft is rewritten in place, with a
   comment on the Plan saying so. An Approved plan is left as it was and moved to
   Superseded, and the new plan is a new Draft.
3. **To approve it**, move the Plan to **Approved**. The factory notices on its next poll,
   or at once if webhooks are set up, and starts implement under the approver's name.
   Adding `factory:implement` to the work item still starts it too.
4. **Implement builds from the approved revision.** It is refused, with a comment saying
   why, when:
   - the Plan is not Approved;
   - the Plan was edited after it was approved (its Description or Title changed). Move it
     to Draft and back to Approved to approve the edit;
   - whoever approved it is not on the list of people allowed to start jobs for the repo.
5. **What it built from is recorded**: in the commit (the trailers `Plan`, `Plan-Revision`,
   `Plan-SHA256` and `Approved-By`), in the pull request's description, in the comment on
   the work item, and on the job.

Where a repo lets `factory:auto` run the stages one after another and the plan approval
override is off, no approval is needed. Implement then records the Plan's revision and
state but does not wait for it.

## Without a Plan type

Where the project's process has no type of the name the setting gives, the plan is written
into a child **Task** named "Plan: <title>", tagged `factory:plan-item`, and it is approved
as before the Plan type: by adding `factory:implement` to the work item. Implement records
the Task's revision, approved by whoever added the tag. The Health screen shows the project
as **In a Task**.

To refuse plan jobs in such a project instead, switch off "A project without that type" (the
setting `plan-fallback-to-task`). A plan job there then fails with a comment saying the
type is missing; the Health screen shows the project as **Refused**.

## Settings

Both are under "Plans and pull requests" in General settings, for the whole factory or one
project. Neither can be set for a repo, since a process belongs to a project. See
[Settings](../settings.md).

| Setting | Default | What it does |
|---|---|---|
| `plan-work-item-type` | `Plan` | The work item type plans are written into |
| `plan-fallback-to-task` | on | Whether a project without that type has its plans written into a Task, or its plan jobs refused |
