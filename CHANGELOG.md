# Changelog

This file records major user-facing capabilities. It omits deployment receipts, workspace details, private records, and operational history.

## Unreleased

- Fixed daily MISC editing so text and the caret render through the same native textarea without a false trailing gap; annotation highlights and read mode remain, and genuine fullwidth or ASCII trailing spaces stay editable.

## Feature highlights

- Added daily plans, completed-work records, notes, projects, and project tasks with local persistence and WorkBuddy synchronization.
- Added reusable templates, recurring plans, date navigation, search, and calendar controls for daily planning.
- Added project timelines, Gantt views, project history, status tracking, and date-aware statistics.
- Added local JSON backup and restore with schema compatibility, alongside CSV and Markdown exports.
- Added expenses and learning items, with linked project views and searchable historical records.
- Added dialog-based editing for plans, completed-work records, and templates, plus drag controls for plan and template ordering.
- Added urgent markers for plans, templates, and recurring rules, and payment-method entry for expenses.
- Added source-range annotations and image attachments to daily notes; annotation data and attachment references use the cloud synchronization adapter.

## Maintenance

Add an entry when a major user-facing capability is confirmed in the source. Use concise feature wording; omit dates or versions unless the release itself has a verified public version, and exclude private data, workspace identifiers, deployment receipts, and test-only changes.
