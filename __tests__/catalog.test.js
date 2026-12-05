import { jest } from "@jest/globals";
import fs from "fs";
import {
  catalogDocument,
  catalogEnvProblems,
  catalogItem,
  catalogProblems,
  isoSeconds,
  itemEvents,
  lastSeq,
  listingSince,
  metadataCache,
  sortNfts,
} from "../src/catalog/lib.js";
import {
  cidOfNftMetadata,
  cidOfUri,
  fetchIpfsBytes,
  fetchIpfsJson,
  ipfsGateway,
  ipfsPathOfUri,
  NotJsonError,
  rateLimitWait,
  RateLimitedError,
} from "../src/ipfs.js";
import { fileUris, filePath, photoUris } from "../src/catalog/media.js";
import { tokenNfts } from "../src/mirror.js";

// The catalog builder's rules (umina-achala-chain#44), the gateway reader and
// the mirror node's token NFT list.

const UMINA = "0.0.2002";
const ACHALA = "0.0.2003";
const TREASURY = "0.0.1001";
const BUYER = "0.0.6006";
const env = {
  UMINA_TOKEN_ID: UMINA,
  ACHALA_TOKEN_ID: ACHALA,
  HCS_TOPIC_ID: "0.0.3003",
  HCS_DISPLAY_TOPIC_ID: "0.0.3004",
  TREASURY_ID: TREASURY,
};

const entry = (sequence_number, event, consensus_timestamp = `${sequence_number}.0`) => ({
  sequence_number,
  consensus_timestamp,
  event,
});
// Events name the item by umina_id or achala_id (umina-achala/umina-achala-web#144)
const idKey = (itemId) => (itemId.startsWith("ACHALA-") ? "achala_id" : "umina_id");
const mint = (seq, tokenId, serial, itemId) =>
  entry(seq, { event: "MINT", token_id: tokenId, serials: [String(serial)], [idKey(itemId)]: itemId });
const compliance = (seq, itemId, tokenId = UMINA) =>
  entry(seq, { event: "COMPLIANCE", token_id: tokenId, serials: [], [idKey(itemId)]: itemId });
const listed = (seq, tokenId, serial, price) =>
  entry(seq, { event: "LISTED", token_id: tokenId, serials: [String(serial)], price, currency: "HBAR" });
const unlisted = (seq, tokenId, serial) => entry(seq, { event: "UNLISTED", token_id: tokenId, serials: [String(serial)] });
const nft = (serial, account_id = TREASURY, extra = {}) => ({
  serial_number: serial,
  account_id,
  deleted: false,
  metadata: Buffer.from(`ipfs://Qm${serial}cid`).toString("base64"),
  ...extra,
});

describe("sortNfts", () => {
  const provenance = [
    mint(1, UMINA, 1, "UMINA-2026-AG-01"),
    mint(2, UMINA, 2, "UMINA-2026-AU-01"),
    mint(3, ACHALA, 1, "ACHALA-2026-PE-02"),
    mint(4, UMINA, 3, "UMINA-2026-OP-01"),
    mint(5, UMINA, 4, "UMINA-2026-OP-02"),
  ];
  const display = [listed(1, UMINA, 1, "45"), listed(2, ACHALA, 1, "120"), listed(3, UMINA, 2, "10"), listed(4, UMINA, 3, "9"), unlisted(5, UMINA, 3)];

  test("a listed NFT the Treasury holds is a candidate, with its metadata CID and MINT", () => {
    const { candidates } = sortNfts({ env, nfts: { umina: [nft(1)], achala: [] }, provenance, display });
    expect(candidates).toEqual([
      { kind: "umina", token_id: UMINA, serial: 1, item_id: "UMINA-2026-AG-01", cid: "Qm1cid", mint: provenance[0] },
    ]);
  });

  test("leaves out each other case with its reason, in kind and serial order", () => {
    const nfts = {
      umina: [nft(5), nft(4), nft(3), nft(2), nft(1, BUYER), nft(6, null, { deleted: true })],
      achala: [nft(1)],
    };
    const { candidates, leftOut } = sortNfts({ env, nfts, provenance, display });
    expect(candidates.map((c) => `${c.kind}/${c.serial}/${c.item_id}`)).toEqual([
      "umina/2/UMINA-2026-AU-01",
      "achala/1/ACHALA-2026-PE-02",
    ]);
    expect(leftOut.map(({ serial, reason }) => [serial, reason])).toEqual([
      [1, `held by ${BUYER}`],
      [3, "not listed"],
      [4, "not listed"],
      [5, "no MINT on the provenance topic"],
    ]);
  });

  test("an Achala is a candidate like an Umiña: no stone NFTs to check", () => {
    const { candidates } = sortNfts({ env, nfts: { umina: [], achala: [nft(1)] }, provenance, display });
    expect(candidates.map((c) => c.item_id)).toEqual(["ACHALA-2026-PE-02"]);
  });

  test("on-chain metadata that is not an ipfs:// URI gives a null CID", () => {
    const odd = nft(1, TREASURY, { metadata: Buffer.from("https://example.com/1.json").toString("base64") });
    expect(sortNfts({ env, nfts: { umina: [odd], achala: [] }, provenance, display }).candidates[0].cid).toBeNull();
  });
});

describe("listingSince", () => {
  const display = [listed(1, UMINA, 7, "50"), listed(3, UMINA, 7, "45")];

  test("gives the latest LISTED as the catalog's price", () => {
    expect(listingSince(display, UMINA, 7, null)).toEqual({
      amount: "45",
      currency: "HBAR",
      listed_seq: 3,
      listed_at: "3.0",
    });
  });

  test("an item sold and returned is not listed by its old LISTED", () => {
    expect(listingSince(display, UMINA, 7, "4.0")).toBeNull();
    expect(listingSince([...display, listed(5, UMINA, 7, "40")], UMINA, 7, "4.0").amount).toBe("40");
  });

  test("UNLISTED after LISTED is not listed", () => {
    expect(listingSince([...display, unlisted(4, UMINA, 7)], UMINA, 7, null)).toBeNull();
  });
});

describe("itemEvents", () => {
  const provenance = [
    compliance(1, "UMINA-2026-AG-01"),
    mint(2, UMINA, 3, "UMINA-2026-AG-01"),
    entry(3, { event: "BURN", token_id: UMINA, serials: ["3"] }),
    compliance(4, "UMINA-2026-AG-01"),
    mint(5, UMINA, 15, "UMINA-2026-AG-01"),
    compliance(6, "ACHALA-2026-PE-01", ACHALA),
    mint(7, ACHALA, 2, "ACHALA-2026-PE-01"),
    entry(8, { event: "SALE", token_id: ACHALA, serials: ["2"], achala_id: "ACHALA-2026-PE-01" }),
    entry(9, { event: "SALE", token_id: UMINA, serials: ["15"], umina_id: "UMINA-2026-AG-01" }),
  ];

  test("an NFT's own events and the COMPLIANCE just before its MINT", () => {
    expect(itemEvents(provenance, UMINA, 15, provenance[4]).map((e) => e.seq)).toEqual([4, 5, 9]);
    expect(itemEvents(provenance, ACHALA, 2, provenance[6]).map((e) => e.seq)).toEqual([6, 7, 8]);
  });

  test("an item ID minted again: the old serial keeps its own history", () => {
    expect(itemEvents(provenance, UMINA, 3, provenance[1]).map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  test("each event has seq, consensus_timestamp (null when missing) and the event", () => {
    const noTs = [{ sequence_number: 1, event: provenance[1].event }];
    expect(itemEvents(noTs, UMINA, 3, noTs[0])).toEqual([{ seq: 1, consensus_timestamp: null, event: provenance[1].event }]);
  });
});

describe("metadataCache", () => {
  const previous = {
    schema_version: 2,
    network: "testnet",
    items: [
      { metadata_cid: "QmA", metadata: { a: 1 } },
      { metadata_cid: "QmB", metadata: { b: 1 } },
    ],
  };

  test("every item's metadata by CID", () => {
    expect([...metadataCache(previous, "testnet").keys()]).toEqual(["QmA", "QmB"]);
  });

  test("empty for another network, another schema version (a version 1 catalog) or no catalog", () => {
    expect(metadataCache(previous, "mainnet").size).toBe(0);
    expect(metadataCache({ ...previous, schema_version: 1 }, "testnet").size).toBe(0);
    expect(metadataCache(null, "testnet").size).toBe(0);
  });
});

describe("catalog/media.js: models and documents (#46)", () => {
  const nftWith = (...files) => ({ metadata: { image: "ipfs://QmPhoto", files } });
  const model = { uri: "ipfs://QmModel", type: "model/gltf-binary" };
  const pdf = { uri: "ipfs://QmDir/receipt.pdf", type: "application/pdf" };

  test("fileUris lists each model and PDF once, an Achala's stones' too, and no photos", () => {
    const achala = nftWith(pdf, { uri: "ipfs://QmText", type: "text/plain" });
    achala.metadata.properties = { uminas: [{ image: "ipfs://QmStone", files: [{ uri: "ipfs://QmStonePdf", type: "application/pdf" }] }] };
    const items = [nftWith({ uri: "ipfs://QmOther", type: "image/jpeg" }, model, pdf), achala];
    expect(fileUris(items)).toEqual([
      { uri: "ipfs://QmModel", type: "model/gltf-binary" },
      { uri: "ipfs://QmDir/receipt.pdf", type: "application/pdf" },
      { uri: "ipfs://QmStonePdf", type: "application/pdf" },
    ]);
  });

  test("photoUris: each item's photos, then each of an Achala's stones' (umina-achala/umina-achala-web#144)", () => {
    const achala = nftWith({ uri: "ipfs://QmPhoto", type: "image/png" });
    achala.metadata.properties = {
      uminas: [
        { image: "ipfs://QmOpal", files: [{ uri: "ipfs://QmOpalBack", type: "image/jpeg" }, pdf] },
        { image: "ipfs://QmChrysocolla", files: [] },
      ],
    };
    expect(photoUris([achala])).toEqual(["ipfs://QmPhoto", "ipfs://QmOpal", "ipfs://QmOpalBack", "ipfs://QmChrysocolla"]);
  });

  test("filePath: media/<ipfs path>/model.glb or document.pdf; null for another type or URI", () => {
    expect(filePath(model.uri, model.type)).toEqual({ file: "media/QmModel/model.glb" });
    expect(filePath(pdf.uri, pdf.type)).toEqual({ file: "media/QmDir/receipt.pdf/document.pdf" });
    expect(filePath("ipfs://QmText", "text/plain")).toBeNull();
    expect(filePath("https://example.com/a.pdf", "application/pdf")).toBeNull();
  });
});

describe("the catalog document", () => {
  const umina = JSON.parse(fs.readFileSync("json/umina-example_1.json", "utf8"));
  const achala = JSON.parse(fs.readFileSync("json/achala-example_1.json", "utf8"));
  const price = { amount: "45", currency: "HBAR", listed_seq: 3, listed_at: "3.0" };
  const ev = [{ seq: 2, consensus_timestamp: "2.0", event: { event: "MINT" } }];
  const nftOf = (item_id, token_id, serial, metadata = umina) => ({ item_id, token_id, serial, cid: `Qm${serial}`, metadata, events: ev });
  const source = {
    mirror: "https://testnet.mirrornode.hedera.com",
    ipfs_gateway: "https://gateway.pinata.cloud/ipfs/",
    umina_token_id: UMINA,
    achala_token_id: ACHALA,
    provenance_topic: "0.0.3003",
    display_topic: "0.0.3004",
    treasury_id: TREASURY,
    provenance_seq: 70,
    display_seq: 5,
  };
  const doc = () =>
    catalogDocument({
      network: "testnet",
      builtAt: "2026-11-20T15:00:00Z",
      source,
      items: [
        catalogItem(nftOf("ACHALA-2026-PE-02", ACHALA, 5, achala), { kind: "achala", price }),
        catalogItem(nftOf("UMINA-2026-AG-02", UMINA, 18), { kind: "umina", price }),
        catalogItem(nftOf("UMINA-2026-AG-01", UMINA, 15), { kind: "umina", price }),
      ],
    });

  test("items sorted by kind, then serial; an Achala carries its stones in its metadata only", () => {
    const { items } = doc();
    expect(items.map((i) => `${i.kind}/${i.serial}`)).toEqual(["umina/15", "umina/18", "achala/5"]);
    expect(items.map((i) => "stones" in i)).toEqual([false, false, false]);
    expect(items[2].metadata.properties.uminas).toHaveLength(5);
  });

  test("keys in a fixed order, schema version 2", () => {
    const catalog = doc();
    expect(catalog.schema_version).toBe(2);
    expect(Object.keys(catalog)).toEqual(["schema_version", "network", "built_at", "source", "items", "media"]);
    expect(Object.keys(catalog.items[2])).toEqual([
      "kind", "item_id", "token_id", "serial", "metadata_cid", "metadata", "events", "price",
    ]);
  });

  test("matches schema/catalog-schema.json", () => {
    expect(catalogProblems(doc())).toEqual([]);
    expect(catalogProblems({ ...doc(), items: [] })).toEqual([]);
  });

  test("media: a photo's two copies or a model's or document's one file (#46)", () => {
    const withMedia = (media) => catalogProblems({ ...doc(), media });
    const photo = { thumb: "media/QmA/thumb.webp", display: "media/QmA/display.webp" };
    expect(withMedia({ "ipfs://QmA": photo, "ipfs://QmM": { file: "media/QmM/model.glb" }, "ipfs://QmD": { file: "media/QmD/document.pdf" } })).toEqual([]);
    expect(withMedia({ "ipfs://QmD": { file: "media/QmD/document.exe" } })).not.toEqual([]);
    expect(withMedia({ "ipfs://QmD": { file: "media/QmD/document.pdf", thumb: "media/QmD/thumb.webp" } })).not.toEqual([]);
    expect(withMedia({ "ipfs://QmA": { thumb: photo.thumb } })).not.toEqual([]);
  });

  test("the schema refuses a stones array, an old stone_id, an ID of the other kind, a bad price or an extra key", () => {
    const bad = (change) => {
      const catalog = doc();
      change(catalog);
      return catalogProblems(catalog);
    };
    expect(bad((c) => (c.items[2].stones = []))).not.toEqual([]);
    expect(bad((c) => (c.items[0].stone_id = c.items[0].item_id))).not.toEqual([]);
    expect(bad((c) => delete c.items[0].item_id)).not.toEqual([]);
    expect(bad((c) => (c.items[0].item_id = "ACHALA-2026-PE-09"))).not.toEqual([]);
    expect(bad((c) => (c.items[2].item_id = "UMINA-2026-AG-09"))).not.toEqual([]);
    expect(bad((c) => (c.items[0].price.amount = "1e3"))).not.toEqual([]);
    expect(bad((c) => (c.items[0].extra = 1))).not.toEqual([]);
    expect(bad((c) => (c.source.treasury_id = "treasury"))).not.toEqual([]);
  });

  test("lastSeq and isoSeconds", () => {
    expect(lastSeq([entry(4, {}), entry(9, {})])).toBe(9);
    expect(lastSeq([])).toBe(0);
    expect(isoSeconds(new Date("2026-11-20T15:00:00.123Z"))).toBe("2026-11-20T15:00:00Z");
  });

  test("catalogEnvProblems needs the tokens, topics and Treasury, and no keys", () => {
    expect(catalogEnvProblems(env)).toEqual([]);
    expect(catalogEnvProblems({ ...env, TREASURY_ID: undefined })).toEqual(["TREASURY_ID is not set"]);
  });
});

describe("ipfs.js", () => {
  const reply = (status, text) => ({ ok: status === 200, status, text: async () => text });
  const sleep = jest.fn(async () => {});

  beforeEach(() => sleep.mockClear());

  test("the gateway: IPFS_GATEWAY or the default, always ending in /", () => {
    expect(ipfsGateway({})).toBe("https://gateway.pinata.cloud/ipfs/");
    expect(ipfsGateway({ IPFS_GATEWAY: "https://ua.example/ipfs" })).toBe("https://ua.example/ipfs/");
  });

  test("CIDs from ipfs:// URIs and from the mirror node's base64 metadata", () => {
    expect(cidOfUri("ipfs://QmAbc")).toBe("QmAbc");
    expect(cidOfUri("ipfs://QmAbc/x.json")).toBeNull();
    expect(cidOfUri("https://x")).toBeNull();
    expect(cidOfNftMetadata(Buffer.from("ipfs://QmAbc").toString("base64"))).toBe("QmAbc");
    expect(cidOfNftMetadata(undefined)).toBeNull();
  });

  test("reads the JSON through the gateway", async () => {
    const fetchFn = jest.fn(async () => reply(200, '{"a":1}'));
    await expect(fetchIpfsJson("QmA", { gateway: "https://g/ipfs/", fetchFn, sleep })).resolves.toEqual({ a: 1 });
    expect(fetchFn.mock.calls[0][0]).toBe("https://g/ipfs/QmA");
  });

  test("tries again after a failed request, waiting longer each time", async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValueOnce(reply(503, ""))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(reply(200, "[1]"));
    await expect(fetchIpfsJson("QmA", { gateway: "https://g/", fetchFn, sleep, waitMs: 10 })).resolves.toEqual([1]);
    expect(sleep.mock.calls).toEqual([[10], [20]]);
  });

  describe("a rate limit, HTTP 429 (umina-achala-chain#51)", () => {
    const limited = (retryAfter) => ({
      ok: false,
      status: 429,
      headers: { get: (name) => (name === "retry-after" ? (retryAfter ?? null) : null) },
    });

    test("waits Retry-After when the gateway gives it, without using up a try", async () => {
      const fetchFn = jest
        .fn()
        .mockResolvedValueOnce(limited("7"))
        .mockResolvedValueOnce(limited("3"))
        .mockResolvedValueOnce(reply(200, "[1]"));
      await expect(fetchIpfsJson("QmA", { gateway: "https://g/", fetchFn, sleep, tries: 1 })).resolves.toEqual([1]);
      expect(sleep.mock.calls).toEqual([[7000], [3000]]);
    });

    test("with no Retry-After, waits longer on each 429 in a row", async () => {
      const fetchFn = jest
        .fn()
        .mockResolvedValueOnce(limited())
        .mockResolvedValueOnce(limited())
        .mockResolvedValueOnce(reply(200, "[1]"));
      await expect(fetchIpfsJson("QmA", { gateway: "https://g/", fetchFn, sleep, rateLimitWaitMs: 100 })).resolves.toEqual([1]);
      expect(sleep.mock.calls).toEqual([[100], [200]]);
    });

    test("gives up with RateLimitedError after rateLimitTries waits", async () => {
      const fetchFn = jest.fn(async () => limited());
      await expect(
        fetchIpfsJson("QmA", { gateway: "https://g/", fetchFn, sleep, rateLimitTries: 2, rateLimitWaitMs: 1 }),
      ).rejects.toBeInstanceOf(RateLimitedError);
      expect(fetchFn).toHaveBeenCalledTimes(3);
      expect(sleep).toHaveBeenCalledTimes(2);
    });

    test("rateLimitWait: Retry-After in seconds or as a date, doubling without it, never over the cap", () => {
      expect(rateLimitWait(limited("12"), 1)).toBe(12000);
      const now = Date.parse("2026-12-05T12:00:00Z");
      expect(rateLimitWait(limited("Sat, 05 Dec 2026 12:00:30 GMT"), 1, { now })).toBe(30000);
      expect(rateLimitWait(limited("Sat, 05 Dec 2026 11:59:00 GMT"), 1, { now })).toBe(0);
      expect(rateLimitWait(limited(), 1)).toBe(10000);
      expect(rateLimitWait(limited(), 3)).toBe(40000);
      expect(rateLimitWait(limited(), 6)).toBe(120000);
      expect(rateLimitWait(limited("900"), 1)).toBe(120000);
      expect(rateLimitWait({ status: 429 }, 2, { waitMs: 5 })).toBe(10);
    });
  });

  test("throws after the last try", async () => {
    const fetchFn = jest.fn(async () => reply(503, ""));
    await expect(fetchIpfsJson("QmA", { gateway: "https://g/", fetchFn, sleep, tries: 2 })).rejects.toThrow(
      "cannot read https://g/QmA after 2 tries: HTTP 503",
    );
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  test("IPFS paths: a CID or <cid>/<file>, safe as a folder name", () => {
    expect(ipfsPathOfUri("ipfs://QmAbc")).toBe("QmAbc");
    expect(ipfsPathOfUri("ipfs://QmAbc/photo_1.png")).toBe("QmAbc/photo_1.png");
    expect(ipfsPathOfUri("ipfs://QmAbc/../x")).toBeNull();
    expect(ipfsPathOfUri("ipfs://QmAbc/a b.png")).toBeNull();
    expect(ipfsPathOfUri("https://x/QmAbc")).toBeNull();
  });

  test("reads a file as bytes, with the same retries", async () => {
    const bytes = Buffer.from([1, 2, 3]);
    const fetchFn = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 502 })
      .mockResolvedValueOnce({ ok: true, status: 200, arrayBuffer: async () => bytes });
    await expect(fetchIpfsBytes("QmA/p.png", { gateway: "https://g/", fetchFn, sleep, waitMs: 10 })).resolves.toEqual(bytes);
    expect(fetchFn.mock.calls.map((c) => c[0])).toEqual(["https://g/QmA/p.png", "https://g/QmA/p.png"]);
    expect(sleep.mock.calls).toEqual([[10]]);
  });

  test("a file that is not JSON throws NotJsonError at once", async () => {
    const fetchFn = jest.fn(async () => reply(200, "<html>"));
    await expect(fetchIpfsJson("QmA", { gateway: "https://g/", fetchFn, sleep })).rejects.toBeInstanceOf(NotJsonError);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("tokenNfts", () => {
  const reply = (status, body) => ({ ok: status === 200, status, json: async () => body, text: async () => "" });

  test("follows the pages, burned NFTs included", async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValueOnce(reply(200, { nfts: [nft(1)], links: { next: "/api/v1/tokens/0.0.2002/nfts?next" } }))
      .mockResolvedValueOnce(reply(200, { nfts: [nft(2, null, { deleted: true })], links: { next: null } }));
    const nfts = await tokenNfts(UMINA, fetchFn);
    expect(nfts.map((n) => [n.serial_number, n.deleted])).toEqual([[1, false], [2, true]]);
    expect(fetchFn.mock.calls[0][0]).toBe("https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.2002/nfts?limit=100&order=asc");
  });

  test("a token the mirror node does not know is an error", async () => {
    await expect(tokenNfts(UMINA, jest.fn(async () => reply(404, {})))).rejects.toThrow("token 0.0.2002 was not found");
  });
});
