# GitHub Issues

Use `gh` with `--repo poppa/mtrek` for issue operations. Use explicit `repos/poppa/mtrek/` paths with `gh api`.

## Issue operations

- Publish issues and specs with `gh issue create --title "<title>" --body-file <file>`.
- Fetch a ticket with `gh issue view <number> --json number,title,body,state,labels,comments`.
- Find tickets with `gh issue list`. Set `--state` and `--label` to match the task.
- Apply or remove labels with `gh issue edit <number> --add-label "<label>"` or `--remove-label "<label>"`. Read [triage labels](triage-labels.md) for the label mapping.
- Comment with `gh issue comment <number> --body-file <file>`. Add the resolution as a comment before closing with `gh issue close <number>`.
- Link sub-issues with `gh issue edit <parent> --add-sub-issue <child>`.
- Record blockers with `gh issue edit <child> --add-blocked-by <blocker>`. Inspect them with `gh issue view <number> --json blockedBy`. A ticket is unblocked when every blocker is closed.

## Pull requests as a triage surface

**PRs as a request surface: no.**

## Wayfinding operations

- Store the map in an issue labelled `wayfinder:map`, with Notes, Decisions so far, and Fog sections.
- Link child tickets as sub-issues and label them `wayfinder:<type>`. Use `research`, `prototype`, `grilling`, or `task` for the type.
- Find the next ticket by listing the map's sub-issues with `gh api --paginate repos/poppa/mtrek/issues/<map>/sub_issues`. In map order, pick the first open ticket with no assignee and no open blockers.
- Claim the chosen ticket with `gh issue edit <number> --add-assignee @me`.
- Resolve by posting the answer on the ticket, closing it, then adding a summary and link to the map's Decisions so far section.
