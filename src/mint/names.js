/**
 * @file mint/names.js
 * @description The NFT name, built by the mint (umina-achala-chain#38). A
 * post or metadata file never types its own: a number copied by hand into
 * the name (chrysocolla A was "#99" but serial 1) can never match the
 * serial. The name is the item's type and its ID, the number on the QR
 * label and the stone page; wallets show the serial beside it.
 *
 * - Umiña: "Opal · UMINA-2026-OP-01"
 * - Achala: "Ring, chrysocolla, gold and opal in gold · ACHALA-2026-RI-01":
 *   the piece type, its stones' types and its mounting materials
 * - A stone inside an Achala (umina-achala/umina-achala-web#144): its type
 *   only, "Opal", or "Chrysocolla × 12" for a group. No wallet shows it; the
 *   Achala's name carries the ID.
 *
 * Pinned metadata (the json/ examples) has a name, which must be the built
 * one (nameProblems); a form post or input metadata file has none
 * (typedNameProblem).
 */

import { STONE_TYPES } from "./stoneTypes.js";
import { PIECE_NAMES } from "./achala.js";

const SEPARATOR = " · ";

/** "a", "a and b", "a, b and c" */
function joinNames(names) {
  const list = [...new Set(names)];
  return list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : (list[0] ?? "");
}

const typeName = (id, types) => types.get(id)?.name.en ?? id;

/**
 * An Umiña's name: its stone type's English name and its umina_id.
 * @param {object} properties
 */
export function uminaName(properties = {}, types = STONE_TYPES) {
  return [typeName(properties.stone_type, types), properties.umina_id].filter(Boolean).join(SEPARATOR);
}

/**
 * The name of a stone inside an Achala: its type, and "× count" for a group.
 * @param {object} properties the stone's properties
 */
export function stoneName(properties = {}, types = STONE_TYPES) {
  const type = typeName(properties.stone_type, types) ?? "";
  return Number.isInteger(properties.count) ? `${type} × ${properties.count}` : type;
}

/**
 * An Achala's name: piece type, its stones' types and its mounting
 * materials, and its achala_id.
 * @param {object} properties
 */
export function achalaName(properties = {}, types = STONE_TYPES) {
  const lower = (text) => String(text).toLowerCase();
  const stones = (Array.isArray(properties.uminas) ? properties.uminas : [])
    .map((s) => s?.properties?.stone_type)
    .filter((id) => typeof id === "string")
    .map((id) => lower(typeName(id, types)));
  const materials = (Array.isArray(properties.mounting_materials) ? properties.mounting_materials : [])
    .map((m) => m?.type)
    .filter((t) => typeof t === "string" && t)
    .map(lower);
  let piece = PIECE_NAMES[properties.piece_type] ?? properties.piece_type ?? "Achala";
  if (stones.length) piece += `, ${joinNames(stones)}`;
  if (materials.length) piece += ` in ${joinNames(materials)}`;
  return [piece, properties.achala_id].filter(Boolean).join(SEPARATOR);
}

/**
 * A problem when a post or input metadata file types its own name, or null.
 * @param {object} input the post or the metadata file as read
 * @param {string} file for the message
 */
export function typedNameProblem(input, file) {
  if (input?.name === null || input?.name === undefined || input?.name === "") return null;
  return `${file} has a name ("${input.name}"): the mint builds the name from the type and the ID; remove it (umina-achala-chain#38)`;
}

/**
 * The name the mint builds: an Achala's when the properties have an
 * achala_id, otherwise an Umiña's.
 * @param {object} metadata
 */
export function builtName(metadata) {
  const properties = metadata?.properties ?? {};
  return properties.achala_id !== undefined ? achalaName(properties) : uminaName(properties);
}

/**
 * For pinned metadata, which has its names: each name that is not the one
 * the mint builds, the item's and, in an Achala, each stone's.
 * @param {object} metadata
 * @param {string} file for the message
 * @returns {string[]}
 */
export function nameProblems(metadata, file) {
  const problems = [];
  const expected = builtName(metadata);
  if (metadata?.name !== expected) {
    problems.push(`${file}: name "${metadata?.name}" should be "${expected}", the name the mint builds`);
  }
  const stones = metadata?.properties?.uminas;
  (Array.isArray(stones) ? stones : []).forEach((stone, i) => {
    const name = stoneName(stone?.properties);
    if (stone?.name !== name) {
      problems.push(`${file}: properties.uminas[${i}].name "${stone?.name}" should be "${name}", the stone's type`);
    }
  });
  return problems;
}
