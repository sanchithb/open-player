# schemas/

Machine-readable contracts of the OpenPlayer specification ([plan.md](../plan.md) Part III, published from `spec/`). Every package's types are generated from these files, so field names are identical in TypeScript, Kotlin, Swift and C++ (§S2.3).

Version of this set: [`VERSION`](VERSION) (`1.0.0-alpha.1`). Changes are listed in [`CHANGELOG.md`](CHANGELOG.md).

## Authoring rules

1. **Dialect.** JSON Schema 2020-12: `"$schema": "https://json-schema.org/draft/2020-12/schema"`.
2. **File name.** `<name>.schema.json`, where `<name>` is kebab-case and unique across the repository. Subfolders by domain are allowed (`drm/`, `analytics/`, `profiles/`, `conformance/` …).
3. **`$id`.** `https://openplayer.dev/schemas/<name>/v1.json`. The major version is in the URL; minor changes are additive and keep the URL (§S20). The config document's `$schema` value is this `$id`.
4. **References.** Same-file: `"#/$defs/X"`. Cross-file: the absolute `$id` plus a JSON pointer, e.g. `"https://openplayer.dev/schemas/common/v1.json#/$defs/Length"`. Never use relative file paths. Shared primitives live in [`common.schema.json`](common.schema.json); reuse them instead of redefining.
5. **Type names.** Every object schema (root and `$defs`) has a `title` in PascalCase. It becomes the generated type name, so titles are unique across all schemas.
6. **Descriptions.** Every property has a `description` of one or two sentences that cites its spec section, e.g. `(§S7.3)`.
7. **Naming (§S1).** Field names are camelCase in config, API, overlay commands and command envelopes; snake_case in analytics events and in records sent to analytics, compliance or log sinks. Enum values are kebab-case everywhere.
8. **Closed objects.** Every object has `"additionalProperties": false`, except documented extension points (host attributes, `metadata`, event `data` maps, plugin `options`, vendor command payloads, `x-<vendor>` fields), which state their rule in the description.
9. **Defaults.** Every optional property that has a default in the spec carries `default`. In the config schema, defaults are normative: they are precedence layer 1 (§S4.2).
10. **Annotation keywords.** Registered with the validator as annotations (they never change validation):

    | Keyword | Value | Meaning |
    |---|---|---|
    | `x-apply` | `hot` \| `next-load` \| `restart` | Config only (§S4.6). Inherited by descendants; every config leaf resolves to exactly one value. |
    | `x-keyed` | `true` | Array merged by element `id` across config layers; `{ "id": "x", "$delete": true }` removes an entry (§S4.2). |
    | `x-macros` | `true` | String accepts `${…}` macros (§S4.5). |
    | `x-unit` | `ms` `s` `min` `h` `days` `kbps` `bytes` `KB` `MB` `px` `fraction` `percent` `Hz` `dB` `LUFS` `deg` | Unit of a number. |
    | `x-spec` | e.g. `"S7.3"` | Spec section(s) that define the item. |
    | `x-since` | e.g. `"1.0"` | Spec version that introduced the item. |
    | `x-deprecated` | string | Why, and what replaces it (§S20). |
    | `x-enum-descriptions` | object | One description per enum value. |
    | `x-platforms` | array of `PlatformId` | Platforms where the item is meaningful. |
    | `x-locked-by` | array of profile IDs | Compliance profiles that lock this config key (generated documentation aid). |
    | `x-codegen` | `"json"` | Generate this schema as a raw JSON value (any) instead of a typed structure: used for recursive expression trees (guard rules) and for patch objects that are validated only after merging. |

11. **Data files.** Normative instances (DRM key systems, error catalogue, compliance profiles, compat entries, stream catalogue) carry `"$schema": "<$id of their schema>"` and are validated against it.
12. **Examples.** `schemas/examples/<name>/*.json` must validate against the schema `<name>`; `schemas/examples/<name>/invalid/*.json` must fail it. Every schema has at least one valid example. Examples taken from plan.md are copied exactly, JSONC turned into strict JSON, and `…` placeholders replaced by realistic values.

## Validate

```sh
pnpm --filter @openplayer/schema-tools validate
```

The validator compiles every `*.schema.json`, checks every data file and example, and fails on the first schema that does not compile.

## Code generation constraints

Types for TypeScript, Kotlin, Swift and C++ are generated from these files by `tools/schema-tools`
(`node tools/schema-tools/src/cli.mjs generate`, manifest [`codegen.json`](codegen.json); details in
[`tools/schema-tools/README.md`](../tools/schema-tools/README.md)). Schemas must also respect:

1. **Type names.** Every `title` and every derived name is a PascalCase type name, unique across all
   schemas, and not a standard type name in a target language (`String`, `Error`, `Data`, `Date`,
   `Result`, `Type`, `List`, `Map` …; the generator rejects them). Untitled inline objects, enums and
   unions are named `<Parent><Property>`; add a `title` to choose a better name.
2. **Unions.** Branches of `oneOf`/`anyOf` must differ in JSON kind (boolean, number/integer, string,
   array, object), except objects that carry a **discriminator**: a member that is `required` in every
   branch and has a different string `const` (or one-value `enum`) in each. Anything else is generated
   as raw JSON and reported as a warning. Do not combine `type` with `oneOf` unless `type` is `object`.
3. **Objects.** Members come from `properties` (flattened across `allOf`). An object whose members are
   only checked by `if`/`then`/`else` or `dependentSchemas` gets no typed members for them; put them in
   `properties`. Use `unevaluatedProperties: false` (with `"type": "object"`) to close an `allOf`
   composition. Recursion is allowed only through arrays (C++ cannot hold a value of its own type).
4. **`x-codegen: "json"`** keeps a subschema as a raw JSON value (recursive expression trees, patch
   objects validated after merging). Prefer it to constructs that rule 2 or 3 would reject.
5. **Values.** Write integers without a fraction or exponent (`1`, not `1.0`) where the schema says
   `integer`; Kotlin and C++ decode them as 64-bit integers. Date-times stay strings in every language,
   so their exact text round-trips.
6. **Null.** A member that is `required` and allows `null` is always written as `null`; an optional
   member that is `null` is written as absent. Do not give `null` a meaning different from absent in a
   document that the generated types encode; patch semantics belong to raw JSON (`x-codegen: "json"`).
7. **Names on the wire.** Member names and enum values are never renamed, so any JSON name is allowed;
   member names that differ only in case style (`fooBar` and `foo_bar`) in one object are allowed but
   produce awkward identifiers.
