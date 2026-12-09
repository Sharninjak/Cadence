# Example data structures

Every value in the companion files is fabricated. Identifiers use the `example-` prefix and are local to these examples; they are not WorkBuddy node IDs, database IDs, or exported records.

| Canonical artifact category | Public example | Shape illustrated |
| --- | --- | --- |
| Project table row | `project-table.csv` | Project dates, progress, notes, timestamps, and sync state |
| Daily plan table row | `daily-plan-table.csv` | Plan date, status, project link, timestamps, and sync state |
| Cloud schema snapshot | `cloud-table-shapes.json` | Table names and field/type definitions, without workspace bindings |
| Source inspection report | `import/source-inspection.json` | Workbook inspection metadata, candidate records, unresolved items, and cell samples |
| Normalized planner backup | `import/normalized-backup.json` | Current-format business tables with synthetic linked records |
| Legacy planner backup | `import/legacy-backup.json` | Earlier backup shape without newer table fields |
| Conversion mapping notes | `import/conversion-mapping.md` | Source-to-target field mapping and unresolved-item handling |
| Validation summary | `import/validation-summary.json` | Counts and checks without machine, browser, or workspace identifiers |
| Full application backup | `example-schema-v11.json` | Importable schema-v11 backup containing a linked project and daily plan |

The examples are separate fixtures for different roles and formats. They are not snapshots of one another or copies of a personal export.
