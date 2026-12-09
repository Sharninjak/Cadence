# Example conversion mapping

This fabricated mapping demonstrates how a spreadsheet-like planner source can be normalized. Cell coordinates and names below are illustrative.

| Source concept | Target table | Target field | Example rule |
| --- | --- | --- | --- |
| Day heading | `daily_plans` | `date` | Parse as `YYYY-MM-DD` |
| Task text | `daily_plans` | `content` | Trim surrounding whitespace; preserve the task wording |
| Completion marker | `daily_plans` | `status` | Map a checked item to `done`; otherwise `todo` |
| Project label | `projects` | `name` | Keep one project row for each resolved label |
| Project reference | `daily_plans` | `project_id` | Link only after the synthetic project is resolved |
| Unclear or conflicting source | review queue | n/a | Leave unresolved; do not guess |

The paired inspection and backup files use independent synthetic content. They are format examples, not a reproducible conversion of a private workbook.
