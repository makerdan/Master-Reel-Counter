# Admin Analytics Regression Tests

## Goal and scope

Protect the response contracts, aggregate calculations, time windows, and
Admin-only boundary of `/api/admin/summary`, `/api/admin/ai-usage`, and
`/api/admin/page-views`. Keep the analytics SQL, database schema, and public
`/api/track/pageview` behavior unchanged.

## Design

Register the actual admin routes in a test Express app and direct database
queries to a disposable PostgreSQL schema containing only the tables used by
these reports. Seed deterministic users, sessions, entries, photos, AI usage
events, and page views at timestamps inside and outside each report's date
windows. Exercise each endpoint as an Admin and a non-Admin, asserting exact
response shapes and aggregate values for Admin requests, and `403` with no
analytics reads for non-Admin requests. The test identity is injected at the
authentication boundary; the production route's role check remains active.

Keep the existing page-view collector tests independent. They continue to
assert that public tracking accepts only coarse data and do not grant access to
any protected analytics report.

## Alternatives considered

- Stub query results: simpler, but does not exercise SQL grouping, date filters,
  or aggregation against controlled rows.
- Source-only assertions: inexpensive, but cannot establish the route's runtime
  response or authorization behavior.

The isolated PostgreSQL approach is selected because it covers the actual query
semantics without changing production analytics code or shared database state.

## Error handling and isolation

Use a unique disposable schema and bounded database operations. Restore mocked
database methods and close test resources even when assertions fail. The route
must return `403` before running report queries for non-Admin identities.

## Verification

Run the focused test during development, then run the admitted `test-standard`
tier. Its registered `unit-tests` step includes the new analytics cases, and
the tier also performs type checking and its other required checks.
