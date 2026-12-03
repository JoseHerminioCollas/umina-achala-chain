/**
 * @file consignment/lib.js
 * @description Helpers for the consignment scripts (consignToMerchant.js,
 * sellConsigned.js, endConsignment.js), for an Umiña or an Achala, each one
 * NFT (umina-achala/umina-achala-web#144). See
 * umina-achala-documents/consignment.md.
 */

import { NftId, TokenId } from "@hashgraph/sdk";
import { ROYALTY, TOKEN_CLASSES } from "../token/lib.js";
import { envProblems, serialProblem } from "../env.js";
import { itemOfSerial } from "../provenance.js";
import ua from "../../config/umina-achala.js";

/**
 * UA's commission on a sale through UA's site, in basis points (30.00%). It
 * includes the token's royalty (config/umina-achala.js, umina-achala-web#90).
 */
export const UA_SHARE_BPS = ua.commissionBps;

/**
 * Splits a price in tinybars into the two payment legs of a consigned sale, so
 * that after the royalty the merchant ends with 70% and UA with 30%
 * (umina-achala-chain#30).
 *
 * HTS takes the royalty from what the NFT's sender receives, which is the
 * merchant, and pays it to the Treasury (UA). It does so once per token among
 * the NFTs that move, each time on the merchant's whole leg (testnet,
 * umina-achala-chain#22, #28). A consignment moves one NFT, an Umiña or an
 * Achala, so it pays one royalty. The merchant's leg is
 * 70% / (1 - royalties × royalty): on 100 HBAR it gives 73.68 to the
 * merchant and 26.32 to UA, the royalty moves 3.68 to UA, leaving 70 and 30.
 *
 * Integer math: the legs add up to the price exactly, and the merchant's leg
 * is rounded up, so any rounding remainder goes to the merchant. Each royalty
 * is rounded down, as HTS does (checked on testnet).
 * @param {bigint} priceTinybars
 * @param {{ numerator: number, denominator: number }} [royalty] each token's royalty
 * @param {number} [royalties] how many royalties HTS charges: the number of
 *   tokens among the NFTs that move (royaltyCount)
 * @returns {{ merchant: bigint, ua: bigint, royalty: bigint, royalties: number, merchantNet: bigint, uaNet: bigint }}
 *   merchant and ua are the legs paid in the transfer; royalty is what HTS
 *   moves from the merchant to UA in all; merchantNet and uaNet are what each ends with
 */
export function consignmentSplit(priceTinybars, royalty = ROYALTY, royalties = 1) {
  if (typeof priceTinybars !== "bigint" || priceTinybars <= 0n) {
    throw new Error("price must be a positive bigint of tinybars");
  }
  if (!Number.isInteger(royalties) || royalties < 1) {
    throw new Error("royalties must be a positive whole number");
  }
  const num = BigInt(royalty.numerator);
  const den = BigInt(royalty.denominator);
  const k = BigInt(royalties);
  if (k * num >= den) throw new Error("the royalties would take the merchant's whole leg");
  // merchant leg = price * (1 - UA share) / (1 - k * royalty), rounded up
  const top = priceTinybars * (10000n - UA_SHARE_BPS) * den;
  const bottom = 10000n * (den - k * num);
  const merchant = (top + bottom - 1n) / bottom;
  const ua = priceTinybars - merchant;
  const royaltyTinybars = k * ((merchant * num) / den);
  return {
    merchant,
    ua,
    royalty: royaltyTinybars,
    royalties,
    merchantNet: merchant - royaltyTinybars,
    uaNet: ua + royaltyTinybars,
  };
}

/**
 * How many royalties HTS charges when these NFTs move together for one
 * payment: one per token among them (umina-achala-chain#28).
 * @param {Array<{ tokenId: { toString(): string } }>} nftIds
 * @returns {number}
 */
export function royaltyCount(nftIds) {
  return new Set(nftIds.map((id) => id.tokenId.toString())).size;
}

/**
 * Lists the problems with a consignment script's environment and serial.
 * @param {Record<string, string | undefined>} env
 * @param {string[]} required names of the variables that must be set
 * @param {string | undefined} serial
 * @returns {string[]}
 */
export function consignmentProblems(env, required, serial) {
  const problems = envProblems(env, required);
  const bad = serialProblem(serial);
  if (bad) problems.push(bad);
  return problems;
}

/**
 * What a consignment script moves for one serial: the one NFT of an Umiña or
 * an Achala, which must have a MINT event and no BURN on the provenance
 * topic; its item ID comes from that MINT.
 * @param {object[]} events the provenance topic's events
 * @param {Record<string, string | undefined>} env
 * @param {string} serial
 * @param {"umina" | "achala"} [tokenClass]
 * @returns {{ problems: string[], nftIds?: NftId[], itemId?: string }}
 */
export function consignmentNfts(events, env, serial, tokenClass = "umina") {
  const tokenId = TokenId.fromString(env[TOKEN_CLASSES[tokenClass].envVar]);
  const { problems, itemId } = itemOfSerial(events, tokenClass, tokenId.toString(), serial);
  if (problems.length) return { problems };
  return { problems: [], nftIds: [new NftId(tokenId, Number(serial))], itemId };
}
