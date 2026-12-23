// The one Ajv configuration used by the validator, the code generator and the round-trip tests.
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

/** Annotation keywords of schemas/README.md rule 10. They never change validation. */
export const ANNOTATIONS = [
  "x-apply", "x-keyed", "x-macros", "x-unit", "x-spec", "x-since", "x-deprecated",
  "x-enum-descriptions", "x-platforms", "x-locked-by", "x-codegen",
];

export function createAjv() {
  const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true, strictRequired: false });
  addFormats(ajv);
  for (const k of ANNOTATIONS) ajv.addKeyword({ keyword: k, schemaType: ["string", "boolean", "object", "array"] });
  return ajv;
}
