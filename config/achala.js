/**
 * @file config/achala.js
 * @description The Achala token class: a piece of jewelry, one NFT that
 * carries its stones in full in properties.uminas (umina-achala-chain#15,
 * #34; umina-achala/umina-achala-web#144). Its ID is in ACHALA_TOKEN_ID in
 * the network's env file.
 */

import schema from "../schema/hip412-achala-schema.json" with { type: "json" };

export default {
  /** Token name, symbol and memo, set at creation. */
  name: "Achala",
  symbol: "ACHALA",
  memo: "Achala: Peruvian jewelry made of Umiña stones",
  /** The env variable that holds the token ID. */
  envVar: "ACHALA_TOKEN_ID",
  /**
   * The ID field, properties.achala_id, is <idPrefix>-YYYY-XX-NN, XX the
   * piece type code: ACHALA-2026-RI-01 is the first ring of 2026.
   */
  idField: "achala_id",
  idPrefix: "ACHALA",
  idExample: "ACHALA-2026-RI-01",
  /** The HIP-412 metadata schema (schema/hip412-achala-schema.json). */
  schema,
  /** The metadata a mint form post starts from (mintNFT.js --form). */
  template: "json/achala-template.json",
};
