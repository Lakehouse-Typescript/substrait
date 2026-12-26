# Substrait features

[Quick start](README.md#quickstart) · [substrait](README.md)

## Build query plans

- Describe a named table, its field types and the expressions to evaluate over it.
- Combine filters, joins and projections. Use `projectNamed` to select and name the output columns together.

## Validate a plan

- Check field references, function anchors and output mappings with `validatePlan`.
- Inspect issues by path or call `assertValidPlan` to stop processing on the first invalid plan.

## Exchange plans

- Serialize a plan into protobuf bytes with `encodePlan` and read it back with `decodePlan`.
- Round-trip complete plans and standalone expressions through protobuf JSON.

[Quickstart](README.md#quickstart) · [Types, expressions, and relations](README.md#types-expressions-and-relations) · [Protobuf JSON](README.md#protobuf-json) · [Validation](README.md#validation)
