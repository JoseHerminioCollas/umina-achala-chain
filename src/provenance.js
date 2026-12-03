/**
 * @file provenance.js
 * @description Reading the provenance topic, shared by the scripts that check
 * an item against it before acting (umina-achala-chain#29): the read with one
 * error message, and finding a serial's MINT and BURN. The display topic is
 * read the same way (#43).
 */

import { topicEvents } from "./mirror.js";
import { itemIdOfEvent } from "./hcs.js";
import { TOKEN_CLASSES } from "./token/lib.js";

/**
 * Reads every event on the provenance topic (HCS_TOPIC_ID) from the mirror
 * node.
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<{ events: object[], problem?: undefined } | { problem: string, events?: undefined }>}
 */
export async function readProvenance(env, read = topicEvents) {
  try {
    return { events: await read(env.HCS_TOPIC_ID) };
  } catch (err) {
    return { problem: `cannot read HCS_TOPIC_ID ${env.HCS_TOPIC_ID}: ${err.message}` };
  }
}

/**
 * Reads every event on the display topic (HCS_DISPLAY_TOPIC_ID): LISTED and
 * UNLISTED (umina-achala-chain#10, #43).
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<{ events: object[], problem?: undefined } | { problem: string, events?: undefined }>}
 */
export async function readDisplay(env, read = topicEvents) {
  try {
    return { events: await read(env.HCS_DISPLAY_TOPIC_ID) };
  } catch (err) {
    return { problem: `cannot read HCS_DISPLAY_TOPIC_ID ${env.HCS_DISPLAY_TOPIC_ID}: ${err.message}` };
  }
}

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
 * The item ID of a serial, from its MINT on the provenance topic, or the
 * problem: no MINT, or burned.
 * @returns {{ problems: string[], itemId?: string }}
 */
export function itemOfSerial(events, tokenClass, tokenId, serial) {
  const { name } = TOKEN_CLASSES[tokenClass];
  const nft = `${tokenId}/${serial}`;
  const mint = mintOfSerial(events, tokenId, serial);
  if (!mint) return { problems: [`${name} ${nft} has no MINT event on the provenance topic`] };
  if (isBurned(events, tokenId, serial)) return { problems: [`${name} ${nft} is burned`] };
  return { problems: [], itemId: itemIdOfEvent(mint.event) };
}
