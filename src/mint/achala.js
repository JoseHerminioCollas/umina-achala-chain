/**
 * @file mint/achala.js
 * @description What an Achala needs beyond an Umiña. An Achala is a piece of
 * jewelry, one NFT that carries its stones in full in properties.uminas
 * (umina-achala/umina-achala-web#144): each stone is a record shaped like a
 * stand-alone Umiña, not an NFT of its own, and a group of small stones of
 * one type is one record with count and total_carats. mounting_materials
 * (gold, silver, macramé, ...) are free text. The buyer gets one NFT.
 *
 * Here: the checks the schema cannot express (achalaProblems), the
 * attributes (withAchalaAttributes, withStoneAttributes), and the mint steps.
 * An Achala is sold, consigned and burned like any one NFT.
 */

import { GENERATED_TRAITS, STONE_TYPES } from "./stoneTypes.js";
import { achalaName, stoneName } from "./names.js";
import { mintSteps as uminaSteps } from "./umina.js";

/** Attribute names the mint script writes for an Achala. */
const ACHALA_TRAITS = ["Piece Type", "Mounting", "Metal", "Stones", "Artisan"];

export const PIECE_NAMES = {
  ring: "Ring",
  pendant: "Pendant",
  necklace: "Necklace",
  earrings: "Earrings",
  bracelet: "Bracelet",
  brooch: "Brooch",
};

const pinned = (uri) => typeof uri === "string" && uri.startsWith("ipfs://") && uri !== "ipfs://pending";

/**
 * The checks on an Achala's properties that the schema cannot express, as
 * messages (umina-achala/umina-achala-web#144): each stone of uminas listed
 * once by its umina_id; a mounting material's document is one of the
 * Achala's files. Each stone's own checks (stone type, certificates, RUC)
 * are run by metadataValidator.js, as for an Umiña.
 * @param {object} properties
 * @param {Array<{ uri: string }>} files the Achala's files
 */
export function achalaProblems(properties = {}, files = []) {
  const problems = [];
  const seen = new Set();
  (Array.isArray(properties.uminas) ? properties.uminas : []).forEach((stone, i) => {
    const id = stone?.properties?.umina_id;
    if (typeof id !== "string") return;
    if (seen.has(id)) problems.push(`properties.uminas[${i}] lists ${id} twice`);
    seen.add(id);
  });
  const uris = new Set(files.map((f) => f?.uri));
  (Array.isArray(properties.mounting_materials) ? properties.mounting_materials : []).forEach((m, i) => {
    if (pinned(m?.document) && !uris.has(m.document)) {
      problems.push(`properties.mounting_materials[${i}].document ${m.document} is not one of the Achala's files`);
    }
  });
  return problems;
}

/**
 * Returns the metadata's attributes with Piece Type, Mounting, Stones and
 * Artisan written from its properties, replacing any hand-written ones (and
 * the Metal of earlier pieces). Mounting is each material with its
 * fineness, "Gold 18k"; Stones is each stone's name, "Opal" or
 * "Chrysocolla × 12".
 */
export function withAchalaAttributes(metadata, types = STONE_TYPES) {
  const { properties = {} } = metadata;
  const generated = [];
  if (PIECE_NAMES[properties.piece_type]) {
    generated.push({ trait_type: "Piece Type", value: PIECE_NAMES[properties.piece_type] });
  }
  const materials = Array.isArray(properties.mounting_materials) ? properties.mounting_materials : [];
  if (materials.length) {
    const capital = (text) => String(text).charAt(0).toUpperCase() + String(text).slice(1);
    generated.push({
      trait_type: "Mounting",
      value: materials.map((m) => [capital(m.type), m.fineness].filter(Boolean).join(" ")).join(", "),
    });
  }
  if (Array.isArray(properties.uminas) && properties.uminas.length) {
    generated.push({
      trait_type: "Stones",
      value: properties.uminas.map((s) => stoneName(s?.properties, types)).join(", "),
    });
  }
  if (properties.artisan_rna) generated.push({ trait_type: "Artisan", value: properties.artisan_rna });
  const kept = (metadata.attributes ?? []).filter((a) => !ACHALA_TRAITS.includes(a.trait_type));
  return { ...metadata, attributes: [...generated, ...kept] };
}

/** Attribute names the mint writes for a group of stones in an Achala. */
const GROUP_TRAITS = ["Count", "Total Weight"];

/**
 * Returns a stone record of an Achala with the attributes an Umiña gets
 * (Stone Type, Materials, Form, Certified by, Certified grade; umina.js),
 * and for a group Count and Total Weight after them, replacing any
 * hand-written ones. Call only after the stone's checks found nothing.
 */
export function withStoneAttributes(stone) {
  const kept = (stone.attributes ?? []).filter((a) => !GROUP_TRAITS.includes(a.trait_type));
  const typed = uminaSteps.withAttributes({ ...stone, attributes: kept });
  const { count, total_carats: carats } = stone.properties ?? {};
  if (!Number.isInteger(count)) return typed;
  const attributes = [...typed.attributes];
  const at = attributes.findIndex((a) => !GENERATED_TRAITS.includes(a.trait_type));
  attributes.splice(at === -1 ? attributes.length : at, 0,
    { trait_type: "Count", value: String(count) },
    { trait_type: "Total Weight", value: `${carats} carats` },
  );
  return { ...typed, attributes };
}

/**
 * The Achala's mint steps (umina-achala-chain#34; umina-achala/umina-achala-web#144);
 * umina.js describes the steps. The stones are records in the Achala's own
 * metadata, not NFTs, and the person who makes the piece is responsible for
 * them meeting the requirements: nothing about them is checked on the
 * ledger.
 */
export const mintSteps = {
  fill: (metadata) => metadata,

  inputProblems: () => [],

  /** Only that the achala_id is not minted yet, which mintNFT.js checks. */
  checkLedger: async () => ({ problems: [], context: {} }),

  /** Piece Type, Mounting, Stones and Artisan; each stone's own attributes. */
  withAttributes: (metadata) => {
    const piece = withAchalaAttributes(metadata);
    const stones = piece.properties?.uminas;
    if (!Array.isArray(stones)) return piece;
    return { ...piece, properties: { ...piece.properties, uminas: stones.map((stone) => withStoneAttributes(stone)) } };
  },

  /** The piece's name and each stone's (#38). */
  withName: (metadata) => {
    const named = { ...metadata, name: achalaName(metadata.properties) };
    const stones = named.properties?.uminas;
    if (!Array.isArray(stones)) return named;
    return {
      ...named,
      properties: { ...named.properties, uminas: stones.map((stone) => ({ ...stone, name: stoneName(stone?.properties) })) },
    };
  },

  /**
   * One COMPLIANCE event for the piece: piece type, artisan, RUC, HS code
   * and how many stone records it carries (not their IDs, which could pass
   * the 1024-byte message limit).
   */
  complianceFields: (properties) => ({
    piece_type: properties.piece_type,
    artisan_rna: properties.artisan_rna,
    vendor_ruc: properties.vendor_ruc,
    hs_code: properties.hs_code,
    stone_count: Array.isArray(properties.uminas) ? properties.uminas.length : 0,
  }),

  /** MINT lists no stones: they are in the metadata. */
  mintFields: () => ({}),

  mintFailureNote: () => null,
};
