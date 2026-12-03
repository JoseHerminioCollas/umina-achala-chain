/**
 * @file mint/achala.js
 * @description What an Achala needs beyond an Umiña. An Achala is a piece of
 * jewelry, one NFT that carries its stones in full in properties.uminas
 * (umina-achala/umina-achala-web#144): each stone is a record shaped like a
 * stand-alone Umiña, not an NFT of its own, and a group of small stones of
 * one type is one record with count and total_carats. mounting_materials
 * (gold, silver, macramé, ...) are free text. The buyer gets one NFT.
 *
 * Here now: the checks the schema cannot express (achalaProblems), the
 * attributes (withAchalaAttributes, withStoneAttributes) and the name.
 * Still in the old model, where the stones were Umiña NFTs moved with the
 * piece, until the mint, sale and transfer step of #144: the mint steps'
 * fill, inputProblems, checkLedger, complianceFields and mintFields, and the
 * ledger and sale helpers (mountedStones, stoneLedgerProblems,
 * achalaSalePlan, ...).
 */

import { GENERATED_TRAITS, STONE_TYPES } from "./stoneTypes.js";
import { nftInfo } from "../mirror.js";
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

/**
 * Sets properties.umina_token_id, the Umiña token every stone of the piece
 * is in, when it is absent, so the form only needs each stone's stone_id and
 * serial. A value already there is kept, and uminaTokenProblem refuses it if
 * it is not the Umiña token.
 */
export function withUminaTokenId(metadata, uminaTokenId) {
  if (metadata.properties?.umina_token_id != null) return metadata;
  return { ...metadata, properties: { ...metadata.properties, umina_token_id: uminaTokenId } };
}

/** A problem when properties.umina_token_id is not the Umiña token, or null. */
export function uminaTokenProblem(properties, uminaTokenId) {
  if (properties.umina_token_id === String(uminaTokenId)) return null;
  return `properties.umina_token_id ${properties.umina_token_id} is not the Umiña token ${uminaTokenId} (UMINA_TOKEN_ID)`;
}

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
 * The stones mounted in an Achala that still exists: stone_id → the
 * Achala's MINT event, from a topic's events. An Achala's MINT lists its
 * stones in from_stone_ids; a BURN of that Achala serial (taken apart)
 * frees them.
 */
export function mountedStones(events, achalaTokenId) {
  const burned = new Set(
    events
      .filter(({ event }) => event.event === "BURN" && event.token_id === String(achalaTokenId))
      .flatMap(({ event }) => event.serials ?? []),
  );
  const mounted = new Map();
  for (const entry of events) {
    const { event } = entry;
    if (
      event.event === "MINT" &&
      event.token_id === String(achalaTokenId) &&
      !(event.serials ?? []).some((serial) => burned.has(String(serial)))
    ) {
      for (const id of event.from_stone_ids ?? []) mounted.set(id, entry);
    }
  }
  return mounted;
}

/**
 * Checks each stone of an Achala against the ledger before anything is sent:
 * minted in the Umiña token under that stone_id and serial (its MINT event),
 * not burned, held by the treasury, and not mounted in another Achala. The
 * stones' token is checked first, by uminaTokenProblem.
 * @param {Array<{ serial: number, stone_id: string }>} stones
 * @param {Array<object | null>} nfts mirror node NFT info per stone (nftInfo)
 * @param {Array<{ sequence_number: number, event: object }>} events the provenance topic
 * @param {{ uminaTokenId: string, achalaTokenId: string, treasuryId: string }} ids
 * @returns {string[]}
 */
export function stoneLedgerProblems(stones, nfts, events, { uminaTokenId, achalaTokenId, treasuryId }) {
  const problems = [];
  const mounted = mountedStones(events, achalaTokenId);
  stones.forEach((stone, i) => {
    const nft = `${uminaTokenId}/${stone.serial}`;
    const mint = events.find(
      ({ event }) =>
        event.event === "MINT" &&
        event.stone_id === stone.stone_id &&
        event.token_id === String(uminaTokenId) &&
        (event.serials ?? []).includes(String(stone.serial)),
    );
    if (!mint) problems.push(`${stone.stone_id}: no MINT event for it with serial ${nft}`);
    const info = nfts[i];
    if (!info) problems.push(`${stone.stone_id}: ${nft} does not exist`);
    else if (info.deleted) problems.push(`${stone.stone_id}: ${nft} is burned`);
    else if (info.account_id !== String(treasuryId)) {
      problems.push(`${stone.stone_id}: ${nft} is held by ${info.account_id}, not the treasury ${treasuryId}`);
    }
    const earlier = mounted.get(stone.stone_id);
    if (earlier) {
      problems.push(
        `${stone.stone_id} is already mounted in Achala ${earlier.event.stone_id} (${achalaTokenId}/${earlier.event.serials.join(",")}, MINT #${earlier.sequence_number})`,
      );
    }
  });
  return problems;
}

/**
 * The stone type of each stone, from its latest COMPLIANCE event, as
 * stone_id → stone type id. Stones with none are left out.
 */
export function stoneTypesFromEvents(events, stones) {
  const ids = new Set(stones.map((s) => s.stone_id));
  const types = new Map();
  for (const { event } of events) {
    if (event.event === "COMPLIANCE" && ids.has(event.stone_id) && event.stone_type) {
      types.set(event.stone_id, event.stone_type);
    }
  }
  return types;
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

/** The COMPLIANCE fields of an Achala, posted before its metadata is pinned. */
export function achalaComplianceFields(properties) {
  return {
    piece_type: properties.piece_type,
    artisan_rna: properties.artisan_rna,
    vendor_ruc: properties.vendor_ruc,
    hs_code: properties.hs_code,
    from_stone_ids: properties.stones.map((s) => s.stone_id),
  };
}

/**
 * Hedera's limit on NFT transfers in one transaction (ledger.nftTransfers.maxLen
 * on mainnet and testnet). An Achala is sold with its stones in one atomic
 * transfer, so it has at most this many NFTs: the Achala and 9 stones. To
 * verify on testnet (umina-achala-chain#26).
 */
export const MAX_NFT_TRANSFERS = 10;

/** The MINT event of a serial of a token, or undefined. */
export function mintOfSerial(events, tokenId, serial) {
  return events.find(
    ({ event }) =>
      event.event === "MINT" &&
      event.token_id === String(tokenId) &&
      (event.serials ?? []).map(String).includes(String(serial)),
  );
}

/** True when a BURN event names this serial of this token. */
export function isBurned(events, tokenId, serial) {
  return events.some(
    ({ event }) =>
      event.event === "BURN" &&
      event.token_id === String(tokenId) &&
      (event.serials ?? []).map(String).includes(String(serial)),
  );
}

/**
 * A problem when an Umiña serial is mounted in an Achala that still exists,
 * or null (umina-achala-chain#24). Such a stone is sold, consigned or burned
 * only with its Achala; burning the Achala frees it. Without an Achala token
 * (ACHALA_TOKEN_ID not set) nothing can be mounted.
 */
export function mountedProblem(events, { uminaTokenId, achalaTokenId, serial }) {
  if (!achalaTokenId) return null;
  const mint = mintOfSerial(events, uminaTokenId, serial);
  if (!mint) return null;
  const achala = mountedStones(events, achalaTokenId).get(mint.event.stone_id);
  if (!achala) return null;
  const { stone_id: achalaId, serials } = achala.event;
  return (
    `${mint.event.stone_id} (${uminaTokenId}/${serial}) is mounted in Achala ${achalaId} ` +
    `(${achalaTokenId}/${serials.join(",")}, MINT #${achala.sequence_number}): it moves only with its Achala, ` +
    `and is freed when the Achala is burned`
  );
}

/**
 * What an Achala sale moves, from the provenance topic: the Achala's own
 * MINT (its stone_id and from_stone_ids) and each stone's Umiña serial, from
 * the stone's MINT (umina-achala-chain#26). Refuses an Achala that was never
 * minted or is burned, a stone with no MINT, a stone whose every serial is
 * burned, a stone with more than one serial not burned (its serial would be
 * a guess), and a piece over MAX_NFT_TRANSFERS. A stone minted again after
 * its old serial was burned (a remint) is the serial not burned.
 * @returns {{ achalaId?: string, stones?: Array<{ stone_id: string, serial: string }>, problems: string[] }}
 */
export function achalaSalePlan(events, { uminaTokenId, achalaTokenId, serial }) {
  const nft = `${achalaTokenId}/${serial}`;
  const mint = mintOfSerial(events, achalaTokenId, serial);
  if (!mint) return { problems: [`Achala ${nft} has no MINT event on the topic`] };
  if (isBurned(events, achalaTokenId, serial)) {
    return { problems: [`Achala ${nft} is burned (the piece was taken apart)`] };
  }
  const problems = [];
  const stones = [];
  for (const stoneId of mint.event.from_stone_ids ?? []) {
    const mints = events.filter(
      ({ event }) =>
        event.event === "MINT" && event.stone_id === stoneId && event.token_id === String(uminaTokenId),
    );
    if (!mints.length) {
      problems.push(`${stoneId} has no MINT event in the Umiña token ${uminaTokenId}`);
      continue;
    }
    // A stone minted again (a remint) has its old serial burned: the one
    // serial that is not burned is the stone.
    const live = mints.filter(({ event }) => !isBurned(events, uminaTokenId, event.serials[0]));
    if (live.length !== 1) {
      problems.push(
        live.length
          ? `${stoneId} was minted ${mints.length} times and ${live.length} of its serials are not burned; sell this Achala by hand`
          : `every serial of ${stoneId} is burned`,
      );
      continue;
    }
    stones.push({ stone_id: stoneId, serial: String(live[0].event.serials[0]) });
  }
  if (!stones.length && !problems.length) problems.push(`Achala ${nft} lists no stones in its MINT`);
  if (stones.length + 1 > MAX_NFT_TRANSFERS) {
    problems.push(
      `Achala ${nft} has ${stones.length} stones: one transfer moves at most ${MAX_NFT_TRANSFERS} NFTs, the Achala and ${MAX_NFT_TRANSFERS - 1} stones`,
    );
  }
  return { achalaId: mint.event.stone_id, stones, problems };
}

/** The fields a SALE of an Achala adds: its stones and their Umiña serials. */
export function achalaSaleFields(stones, uminaTokenId) {
  return {
    from_stone_ids: stones.map((s) => s.stone_id),
    umina_token_id: String(uminaTokenId),
    umina_serials: stones.map((s) => String(s.serial)),
  };
}

/**
 * What minting an Achala does at each step that differs by token class
 * (umina-achala-chain#34); umina.js describes the steps. The stones are named
 * by stone_id and serial, all in the Umiña token (UMINA_TOKEN_ID).
 */
export const mintSteps = {
  /** properties.umina_token_id from UMINA_TOKEN_ID when it is absent. */
  fill: (metadata, env) => (env.UMINA_TOKEN_ID ? withUminaTokenId(metadata, env.UMINA_TOKEN_ID) : metadata),

  /**
   * properties.umina_token_id must be the Umiña token. A missing
   * UMINA_TOKEN_ID is reported here only for --images-only, which skips the
   * environment check that otherwise reports it.
   */
  inputProblems: (metadata, env, { imagesOnly } = {}) => {
    if (!env.UMINA_TOKEN_ID) {
      return imagesOnly ? ["UMINA_TOKEN_ID is missing; it fills properties.umina_token_id"] : [];
    }
    const problem = uminaTokenProblem(metadata.properties ?? {}, env.UMINA_TOKEN_ID);
    return problem ? [problem] : [];
  },

  /**
   * Each stone, on the mirror node and in the topic's events: in the Umiña
   * token, matching its MINT event, not burned, held by the treasury and not
   * mounted in another Achala. The context has the stones and their types.
   */
  checkLedger: async (metadata, events, env, tokenId) => {
    const { stones } = metadata.properties;
    let nfts;
    try {
      nfts = await Promise.all(stones.map((s) => nftInfo(env.UMINA_TOKEN_ID, s.serial)));
    } catch (err) {
      return { error: `Cannot check the stones on the mirror node: ${err.message}` };
    }
    const problems = stoneLedgerProblems(stones, nfts, events, {
      uminaTokenId: env.UMINA_TOKEN_ID,
      achalaTokenId: tokenId,
      treasuryId: env.TREASURY_ID,
    });
    if (problems.length) return { problems };
    return {
      problems: [],
      context: { stoneTypeById: stoneTypesFromEvents(events, stones) },
      message: `Stones checked: ${stones.map((s) => s.stone_id).join(", ")}`,
    };
  },

  /** Piece Type, Mounting, Stones and Artisan. */
  withAttributes: (metadata) => withAchalaAttributes(metadata),

  /** The name, built from the piece, its stones and mounting, and its achala_id (#38). */
  withName: (metadata) => ({ ...metadata, name: achalaName(metadata.properties) }),

  complianceFields: (properties) => achalaComplianceFields(properties),

  /** The stones, which the MINT event records as mounted. */
  mintFields: (metadata) => ({ from_stone_ids: metadata.properties.stones.map((s) => s.stone_id) }),

  mintFailureNote: (metadata) =>
    `Without its MINT event the Achala's stones are not recorded as mounted: ${metadata.properties.stones
      .map((s) => s.stone_id)
      .join(", ")}.`,
};
