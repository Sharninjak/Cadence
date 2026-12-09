# Synthetic data examples

All files in this directory are independently fabricated. `field-guide.md` maps canonical data categories to each example without exposing private artifact names. CSV files illustrate table rows; `cloud-table-shapes.json` illustrates remote schema field types without workspace bindings. The `import/` directory contains distinct source-inspection, normalized-backup, legacy-backup, mapping, and validation examples. None is copied from a personal export, and no sample identifier is a WorkBuddy node or database ID.

`example-schema-v11.json` is a complete, importable Cadence backup example using `schema_version` 11. It contains one fictional project and one linked daily plan; every other supported table is an empty array.

## Import

1. Run the app locally with `node scripts/dev.mjs`.
2. Open **统计** → **数据备份与导入** → **导入 JSON**.
3. Select `example-schema-v11.json` and review the preview before confirming.

Import runs locally and merges by record ID. Existing records with the same ID and an equal or newer timestamp are skipped. The app offers to download a pre-import backup before writing.

The schema-v11 example contains no attachments, account identifiers, cloud database IDs, or real records. It is format guidance, not a restore file for a personal workspace. The other files illustrate distinct source and reporting formats and are not full backup imports.
