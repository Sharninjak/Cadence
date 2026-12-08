# Example import

`example-schema-v11.json` is a fabricated Cadence backup example using `schema_version` 11. It contains one fictional project and one linked daily plan; every other supported table is an empty array. IDs, names, dates, notes, and timestamps are synthetic and do not come from a user export or workspace.

## Import

1. Run the app locally with `node scripts/dev.mjs`.
2. Open **统计** → **数据备份与导入** → **导入 JSON**.
3. Select `example-schema-v11.json` and review the preview before confirming.

Import runs locally and merges by record ID. Existing records with the same ID and an equal or newer timestamp are skipped. The app offers to download a pre-import backup before writing.

The example intentionally contains no attachments, account identifiers, cloud database IDs, or real records. It is format guidance, not a restore file for a personal workspace.
