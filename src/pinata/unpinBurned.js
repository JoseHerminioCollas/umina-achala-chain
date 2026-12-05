/**
 * @file unpinBurned.js
 * @description Unpins from Pinata the IPFS files of burned NFTs that no
 * existing NFT uses: their metadata file, photos and documents.
 *
 * NETWORK=testnet node src/pinata/unpinBurned.js [--dry-run]
 *
 * It reads every NFT of the Umiña and Achala tokens from the mirror node,
 * burned ones included, and each one's metadata through the IPFS gateway. A
 * CID used by any NFT that still exists is kept. If the metadata of an
 * existing NFT cannot be read, it stops and unpins nothing, since that NFT's
 * files are not known. When a burned NFT's metadata cannot be read, the
 * Pinata pin list says why (umina-achala-chain#51): not pinned, an earlier run
 * unpinned it and there is nothing to do; still pinned, the gateway failed, so
 * nothing of that NFT is unpinned (its photos and documents are not known) and
 * the run ends with a non-zero exit, naming it, for a later run to finish.
 * Each CID is unpinned with one call; one the account does not pin is
 * skipped. --dry-run lists the CIDs and unpins nothing (it still reads the pin
 * list). Nothing is sent to Hedera. Gateway reads run 2 at a time, with a line
 * per NFT, since the public gateway takes seconds per file and limits how
 * many it answers (HTTP 429, waited out in ipfs.js).
 */

import { envProblems } from "../env.js";
import { fetchIpfsJson } from "../ipfs.js";
import { tokenNfts } from "../mirror.js";
import { fail, loadEnv, parseScriptArgs, runScript } from "../script.js";
import { isPinned, mapLimit, mirrorNftCid, nftCids, orphanCids, unpin } from "./lib.js";

const args = parseScriptArgs({ "dry-run": { type: "boolean" } }, 0);
const dryRun = Boolean(args.values["dry-run"]);
if (!args.problems.length) loadEnv();

const USAGE = `Unpin from Pinata the files of burned NFTs that no existing NFT uses.

Usage: NETWORK=testnet node src/pinata/unpinBurned.js [--dry-run]

Needs UMINA_TOKEN_ID, ACHALA_TOKEN_ID and PINATA_JWT (with the unpin and
pinList scopes). --dry-run lists the CIDs and unpins nothing. A burned NFT
whose metadata is still pinned but cannot be read is skipped, and the run
ends with a non-zero exit: run it again later. Nothing is sent to Hedera.`;

/** Gateway and Pinata reads running at once. */
const READS_AT_ONCE = 2;

const TOKENS = [
  ["Umiña", "UMINA_TOKEN_ID"],
  ["Achala", "ACHALA_TOKEN_ID"],
];

runScript("Unpin failed", async () => {
  if (args.problems.length) return fail(args.problems);
  const problems = envProblems(process.env, ["UMINA_TOKEN_ID", "ACHALA_TOKEN_ID", "PINATA_JWT"]);
  if (problems.length) return fail(problems);
  const jwt = process.env.PINATA_JWT;

  // --- 1. Every NFT and the CIDs it uses ---
  const mirror = [];
  for (const [name, envVar] of TOKENS) {
    for (const nft of await tokenNfts(process.env[envVar])) mirror.push({ name, nft });
  }
  console.log(`Reading the metadata of ${mirror.length} NFTs through the IPFS gateway (${READS_AT_ONCE} at a time)...`);
  const unreadable = [];
  const skipped = [];
  let done = 0;
  const nfts = await mapLimit(mirror, READS_AT_ONCE, async ({ name, nft }) => {
    const label = `${name} #${nft.serial_number}`;
    const deleted = Boolean(nft.deleted);
    const cid = mirrorNftCid(nft);
    let metadata = null;
    let known = true;
    let note = "";
    if (cid) {
      try {
        // A burned NFT's metadata may be unpinned already: fewer tries.
        metadata = await fetchIpfsJson(cid, deleted ? { tries: 2, timeoutMs: 15000 } : undefined);
      } catch (err) {
        if (!deleted) {
          unreadable.push(`${label}: ${err.message}`);
          note = ", NOT READABLE";
        } else if (await isPinned(cid, jwt)) {
          // The gateway failed: its files are not known, so none is unpinned, not even the metadata
          known = false;
          skipped.push(`${label}: its metadata ${cid} is pinned but could not be read (${err.message})`);
          note = ", metadata pinned but NOT READABLE: skipped";
        } else {
          known = false;
          note = ", metadata already unpinned: nothing to do";
        }
      }
    } else if (!deleted) {
      unreadable.push(`${label}: its on-chain metadata is not an ipfs:// URI`);
      note = ", no ipfs:// URI";
    }
    console.log(`  [${++done}/${mirror.length}] ${label}${deleted ? " (burned)" : ""}${note}`);
    return { label, deleted, cids: known ? nftCids(cid, metadata) : [] };
  });
  if (unreadable.length) return fail(unreadable, "Cannot read the files of existing NFTs; nothing unpinned");

  // --- 2. The CIDs only burned NFTs use ---
  const orphans = orphanCids(nfts);
  const burned = nfts.filter((n) => n.deleted).length;
  console.log(`${nfts.length} NFTs, ${burned} burned; ${orphans.length} CIDs used only by burned NFTs:`);
  for (const { cid, nfts: labels } of orphans) console.log(`  ${cid}  (${labels.join(", ")})`);

  if (dryRun) {
    if (orphans.length) console.log("Dry run, nothing unpinned.");
  } else if (orphans.length) {
    // --- 3. Unpin, one at a time; a CID the account does not pin is skipped ---
    let unpinned = 0;
    for (const [i, { cid }] of orphans.entries()) {
      const result = await unpin(cid, jwt);
      if (result === "unpinned") unpinned++;
      console.log(`  [${i + 1}/${orphans.length}] ${result === "unpinned" ? "✅ unpinned" : "already not pinned"} ${cid}`);
    }
    console.log(`✅ ${unpinned} CIDs unpinned, ${orphans.length - unpinned} were not pinned.`);
  }

  // --- 4. The burned NFTs left for a later run ---
  if (skipped.length) fail(skipped, `${skipped.length} burned NFTs skipped, nothing of them unpinned: run again later`);
}, { usage: USAGE });
