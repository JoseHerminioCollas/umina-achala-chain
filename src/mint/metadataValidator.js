/**
 * Importable validator for HIP-412 Umiña and Achala metadata: the class's JSON
 * schema, then the checks a schema cannot express (umina-achala-chain#5, #14,
 * #16):
 * - properties.stone_type and properties.materials are ids from
 *   schema/stone-types.json, not deprecated and not fossils
 * - properties.vendor_ruc and properties.reinfo_id (the miner's RUC) have a
 *   valid SUNAT check digit; mining_concession is a 9-digit Código Único
 *   (the schema checks that)
 * - a certificate of the stone's type names its stone_type (#38), and a
 *   pinned certificate's document is one of the stone's own files
 * - for an Achala (umina-achala/umina-achala-web#144): each stone in uminas
 *   gets the checks above, as an Umiña does; then achalaProblems in
 *   achala.js: each stone listed once, a mounting material's document in
 *   the Achala's files
 */
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { stoneTypeProblems } from "./stoneTypes.js";
import { achalaProblems } from "./achala.js";
import { certificateFileProblems, identificationProblems } from "./certifications.js";
import { TOKEN_CLASSES } from "../token/lib.js";
import stoneSchema from "../../schema/stone-schema.json" with { type: "json" };

const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
addFormats(ajv);
// The stone's properties, shared by the Umiña schema and each stone of an Achala
ajv.addSchema(stoneSchema);
const validators = Object.fromEntries(
  Object.entries(TOKEN_CLASSES).map(([key, { schema }]) => [key, ajv.compile(schema)]),
);

/** The class of a metadata file from its ID field: achala for an achala_id, else umina. */
export function classOfMetadata(metadata) {
  const properties = metadata?.properties ?? {};
  const found = Object.keys(TOKEN_CLASSES).find((key) => properties[TOKEN_CLASSES[key].idField] !== undefined);
  return found ?? "umina";
}

/**
 * True when an 11-digit RUC's last digit matches SUNAT's modulo-11 check
 * digit (weights 5 4 3 2 7 6 5 4 3 2; 10 becomes 0 and 11 becomes 1).
 */
export function rucCheckDigitOk(ruc) {
  if (!/^\d{11}$/.test(ruc)) return false;
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((total, w, i) => total + w * Number(ruc[i]), 0);
  const digit = { 10: 0, 11: 1 }[11 - (sum % 11)] ?? 11 - (sum % 11);
  return digit === Number(ruc[10]);
}

const filesOf = (record) => (Array.isArray(record?.files) ? record.files : []);

/** The RUC fields with a wrong check digit, as errors under path. */
function rucErrors(properties, path) {
  const errors = [];
  // REINFO profiles are tracked by the miner's RUC, so reinfo_id is a RUC too
  for (const field of ["vendor_ruc", "reinfo_id"]) {
    const ruc = properties[field];
    if (typeof ruc === "string" && /^\d{11}$/.test(ruc) && !rucCheckDigitOk(ruc)) {
      errors.push({ instancePath: `${path}/${field}`, message: `"${ruc}" is not a valid RUC: its check digit does not match` });
    }
  }
  return errors;
}

/**
 * The checks a stone gets beyond the schema, a stand-alone Umiña or a stone
 * of an Achala: stone types, certificates, RUC check digits.
 * @param {object} record the Umiña's metadata or the stone's entry in uminas
 * @param {string} path where its properties are, e.g. /properties/uminas/0/properties
 */
function stoneErrors(record, path) {
  const properties = record?.properties ?? {};
  const problems = [
    ...stoneTypeProblems(properties),
    ...identificationProblems(properties),
    ...certificateFileProblems(properties, filesOf(record)),
  ];
  return [...problems.map((message) => ({ instancePath: path, message })), ...rucErrors(properties, path)];
}

/** The checks beyond the schema, as errors shaped like Ajv's. */
export function complianceErrors(metadata, tokenClass = "umina") {
  const properties = metadata?.properties ?? {};
  if (tokenClass !== "achala") return stoneErrors(metadata, "/properties");
  const stones = Array.isArray(properties.uminas) ? properties.uminas : [];
  return [
    ...stones.flatMap((stone, i) => stoneErrors(stone, `/properties/uminas/${i}/properties`)),
    ...achalaProblems(properties, filesOf(metadata)).map((message) => ({ instancePath: "/properties", message })),
    ...rucErrors(properties, "/properties"),
  ];
}

/**
 * Validates metadata of a token class (umina or achala) against its schema
 * and the checks above.
 */
export function validateMetadata(metadata, tokenClass = "umina") {
  const validate = validators[tokenClass];
  if (!validate) throw new Error(`no metadata schema for token class "${tokenClass}"`);
  const schemaValid = validate(metadata);
  const errors = [...(validate.errors ?? []), ...complianceErrors(metadata, tokenClass)];
  return { valid: schemaValid && errors.length === 0, errors: errors.length ? errors : null };
}
