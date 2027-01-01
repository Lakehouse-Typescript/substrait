# Substrait features

[Project overview](README.md) · [Quick start](README.md#quick-start) · [Guide](GUIDE.md)

## Build query plans

- Start with the table name and field types, then add expressions that select or transform those fields.
- [Filter a table before selecting columns](GUIDE.md#filter-before-selecting-columns) and render the plan as ANSI or Spark SQL.
- [Execute composite joins and grouped measures](GUIDE.md#join-tables-and-group-results) through a bound query tree or ANSI and Spark SQL.
- Combine filters, joins and projections. Use `projectNamed` to select and name the output columns together.

## Validate a plan

- Check field references, function anchors and output mappings with `validatePlan`.
- Inspect issues by path or call `assertValidPlan` to stop processing on the first invalid plan.

## Exchange plans

- Serialize a plan into protobuf bytes with `encodePlan` and read it back with `decodePlan`.
- Round-trip complete plans and standalone expressions through protobuf JSON.
- [Compile a named table query](GUIDE.md#compile-a-named-table-query) from a document or binary plan for native execution in Velox.

[Quickstart](README.md#quickstart) · [Types, expressions, and relations](GUIDE.md#types-expressions-and-relations) · [Protobuf JSON](GUIDE.md#protobuf-json) · [Validation](README.md#validation)
