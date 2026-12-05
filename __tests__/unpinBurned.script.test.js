import { jest } from "@jest/globals";

// Runs src/pinata/unpinBurned.js itself (it runs on import) with dotenv, the
// mirror node, the IPFS gateway and Pinata mocked (fetch), for the case of a
// burned NFT whose metadata cannot be read (umina-achala-chain#51).

const UMINA = "0.0.2002";
const ACHALA = "0.0.2003";
const MIRROR = "https://testnet.mirrornode.hedera.com";

const uri = (cid) => Buffer.from(`ipfs://${cid}`).toString("base64");
const nft = (serial, cid, deleted = false) => ({ serial_number: serial, deleted, metadata: uri(cid) });
const metadata = (photo, doc) => ({ image: `ipfs://${photo}`, files: [{ uri: `ipfs://${doc}`, type: "application/pdf" }] });

let calls;

/**
 * nfts: { tokenId: [nft] }; files: { cid: json, or a status number };
 * pinned: CIDs the account pins.
 */
function mockDependencies({ nfts, files, pinned }) {
  calls = { unpinned: [], pinList: [] };
  jest.doMock("dotenv", () => ({ __esModule: true, default: { config: jest.fn() } }));
  // The gateway reader's retries, without their real waits
  jest.doMock("../src/ipfs.js", () => {
    const actual = jest.requireActual("../src/ipfs.js");
    return { ...actual, fetchIpfsJson: (cid, options) => actual.fetchIpfsJson(cid, { ...options, sleep: async () => {} }) };
  });
  const reply = (status, body) => ({
    ok: status === 200,
    status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  });
  global.fetch = jest.fn(async (url, init = {}) => {
    let m;
    if ((m = /^https:\/\/api\.pinata\.cloud\/data\/pinList\?hashContains=(\w+)/.exec(url))) {
      calls.pinList.push(m[1]);
      return reply(200, { rows: pinned.includes(m[1]) ? [{ ipfs_pin_hash: m[1], date_unpinned: null }] : [] });
    }
    if ((m = /^https:\/\/api\.pinata\.cloud\/pinning\/unpin\/(\w+)$/.exec(url)) && init.method === "DELETE") {
      calls.unpinned.push(m[1]);
      return reply(200, "OK");
    }
    if ((m = new RegExp(`^${MIRROR}/api/v1/tokens/([\\d.]+)/nfts\\?`).exec(url))) {
      return reply(200, { nfts: nfts[m[1]] ?? [], links: { next: null } });
    }
    if (url.startsWith(MIRROR)) return reply(404, {});
    const file = files[url.slice(url.lastIndexOf("/") + 1)];
    if (file === undefined) return reply(504, "");
    return typeof file === "number" ? reply(file, "") : reply(200, JSON.stringify(file));
  });
}

const logs = () => console.log.mock.calls.map((c) => c.join(" ")).join("\n");
const errors = () => console.error.mock.calls.map((c) => c.join(" ")).join("\n");

async function run(...args) {
  process.argv = ["node", "src/pinata/unpinBurned.js", ...args];
  await import("../src/pinata/unpinBurned.js");
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    if (/✅ \d+ CIDs unpinned|Dry run|❌/.test(`${logs()}\n${errors()}`)) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("unpinBurned.js: a burned NFT whose metadata cannot be read", () => {
  const env = { ...process.env };
  const argv = [...process.argv];
  const fetchBefore = global.fetch;

  beforeEach(() => {
    jest.resetModules();
    Object.assign(process.env, { NETWORK: "testnet", UMINA_TOKEN_ID: UMINA, ACHALA_TOKEN_ID: ACHALA, PINATA_JWT: "jwt" });
    delete process.env.IPFS_GATEWAY;
    process.exitCode = undefined;
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...env };
    process.argv = argv;
    global.fetch = fetchBefore;
    process.exitCode = undefined;
  });

  // Umiña #1 lives; #2 burned and readable; Achala #7 burned, its metadata not readable
  const nfts = {
    [UMINA]: [nft(1, "QmMeta1"), nft(2, "QmMeta2", true)],
    [ACHALA]: [nft(7, "QmMeta7", true)],
  };
  const files = { QmMeta1: metadata("QmPhoto1", "QmShared"), QmMeta2: metadata("QmPhoto2", "QmShared") };

  test("still pinned: the gateway failed, so nothing of it is unpinned, and the run ends non-zero naming it", async () => {
    mockDependencies({ nfts, files, pinned: ["QmMeta2", "QmPhoto2", "QmMeta7", "QmPhoto7"] });
    await run();

    expect(calls.pinList).toEqual(["QmMeta7"]);
    expect(calls.unpinned).toEqual(["QmMeta2", "QmPhoto2"]);
    expect(logs()).toContain("Achala #7 (burned), metadata pinned but NOT READABLE: skipped");
    expect(errors()).toContain("1 burned NFTs skipped, nothing of them unpinned: run again later");
    expect(errors()).toContain("Achala #7: its metadata QmMeta7 is pinned but could not be read");
    expect(process.exitCode).toBe(1);
  });

  test("not pinned: an earlier run unpinned it, nothing to do, and the run ends OK", async () => {
    mockDependencies({ nfts, files, pinned: ["QmMeta2", "QmPhoto2"] });
    await run();

    expect(calls.pinList).toEqual(["QmMeta7"]);
    expect(calls.unpinned).toEqual(["QmMeta2", "QmPhoto2"]);
    expect(logs()).toContain("Achala #7 (burned), metadata already unpinned: nothing to do");
    expect(console.error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  test("--dry-run reads the pin list, unpins nothing, and still reports the skipped NFT", async () => {
    mockDependencies({ nfts, files, pinned: ["QmMeta7"] });
    await run("--dry-run");

    expect(calls.pinList).toEqual(["QmMeta7"]);
    expect(calls.unpinned).toEqual([]);
    expect(logs()).toContain("Dry run, nothing unpinned.");
    expect(errors()).toContain("Achala #7: its metadata QmMeta7 is pinned but could not be read");
    expect(process.exitCode).toBe(1);
  });

  test("an existing NFT that cannot be read still stops the run before any unpin", async () => {
    mockDependencies({ nfts, files: { QmMeta2: files.QmMeta2 }, pinned: [] });
    await run();

    expect(calls.unpinned).toEqual([]);
    expect(errors()).toContain("Cannot read the files of existing NFTs; nothing unpinned");
    expect(process.exitCode).toBe(1);
  });
});
