---
name: Locale-number ambiguity
description: The separator policy for ambiguous spreadsheet number strings when the source locale is unknown.
---

When a spreadsheet number has exactly one comma followed by three digits, preserve the established US thousands interpretation. Reject malformed repeated or mixed grouping rather than deleting separators and guessing.

**Why:** A value such as `1,234` cannot be distinguished from a decimal-comma value without locale metadata, while existing comma-thousands spreadsheets must retain their meaning.

**How to apply:** Use this rule for free-text inventory numbers unless the input supplies reliable locale metadata that supports a different interpretation.
