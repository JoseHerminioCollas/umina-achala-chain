import { jest } from "@jest/globals";
import fs from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";
import { withPlaceholderAssets } from "../src/mint/lib.js";
import { actualSdk } from "../testHelpers/actualSdk.js";

// Runs src/catalog/buildCatalog.js itself (it runs on import) with dotenv,
// the Hedera client, the mirror node and the IPFS gateway mocked; the catalog
// is written to a real temporary folder (umina-achala-chain#44).

const UMINA = "0.0.2002";
const ACHALA = "0.0.2003";
const TREASURY = "0.0.1001";
const PROVENANCE = "0.0.3003";
const DISPLAY = "0.0.3004";
const BUYER = "0.0.6006";
const MIRROR = "https://testnet.mirrornode.hedera.com";
const GATEWAY = "https://gateway.pinata.cloud/ipfs/";

// each photo: ipfs://QmPhoto<item ID without dashes>
const photoCid = (itemId) => `QmPhoto${itemId.replace(/-/g, "")}`;
const uminaMetadata = (uminaId) => {
  const m = withPlaceholderAssets(JSON.parse(fs.readFileSync("json/umina-example_1.json", "utf8")));
  m.properties.umina_id = uminaId;
  m.image = `ipfs://${photoCid(uminaId)}`;
  m.files = [];
  return m;
};
// The pendant: one NFT carrying one stone, a gold nugget, in its metadata
// (umina-achala/umina-achala-web#144); the stone's photo is its own
const achalaMetadata = (stoneFiles = []) => {
  const m = withPlaceholderAssets(JSON.parse(fs.readFileSync("json/achala-example_1.json", "utf8")));
  m.properties.achala_id = "ACHALA-2026-PE-02";
  m.image = `ipfs://${photoCid("ACHALA-2026-PE-02")}`;
  m.files = [];
  m.properties.mounting_materials = m.properties.mounting_materials.map(({ document, ...material }) => material);
  const gold = m.properties.uminas.find((stone) => stone.properties.umina_id === "UMINA-2026-AU-02");
  gold.properties.umina_id = "UMINA-2026-AU-01";
  gold.image = `ipfs://${photoCid("UMINA-2026-AU-01")}`;
  gold.files = stoneFiles;
  m.properties.uminas = [gold];
  return m;
};

const idKey = (itemId) => (itemId.startsWith("ACHALA-") ? "achala_id" : "umina_id");
const mint = (tokenId, serial, itemId) => ({
  event: "MINT", token_id: tokenId, serials: [String(serial)], [idKey(itemId)]: itemId,
});
const provenanceEvents = [
  { event: "COMPLIANCE", token_id: UMINA, serials: [], umina_id: "UMINA-2026-AG-01" },
  mint(UMINA, 7, "UMINA-2026-AG-01"),
  mint(UMINA, 8, "UMINA-2026-AU-03"),
  mint(UMINA, 9, "UMINA-2026-OP-01"),
  mint(ACHALA, 1, "ACHALA-2026-PE-02"),
];
const listed = (ts, tokenId, serial, price) => ({
  ts, event: { event: "LISTED", token_id: tokenId, serials: [String(serial)], price, currency: "HBAR" },
});
const defaultDisplay = [listed("10.0", UMINA, 7, "45"), listed("11.0", ACHALA, 1, "120")];

const nft = (serial, account_id = TREASURY, extra = {}) => ({
  serial_number: serial, account_id, deleted: false,
  metadata: Buffer.from(`ipfs://Qm${serial}x`).toString("base64"), ...extra,
});
const defaultNfts = () => ({
  [UMINA]: [nft(7), nft(8), nft(9)],
  [ACHALA]: [{ ...nft(1), metadata: Buffer.from("ipfs://QmAchala1").toString("base64") }],
});
// a 2000 × 1200 photo with transparency, as the gateway serves it
let PHOTO;
beforeAll(async () => {
  PHOTO = await sharp({
    create: { width: 2000, height: 1200, channels: 4, background: { r: 200, g: 120, b: 40, alpha: 0.5 } },
  }).png().toBuffer();
});
const photoFiles = () =>
  Object.fromEntries(
    ["UMINA-2026-AG-01", "UMINA-2026-AU-01", "UMINA-2026-AU-03", "UMINA-2026-OP-01", "ACHALA-2026-PE-02"].map((id) => [photoCid(id), PHOTO]),
  );

const defaultFiles = () => ({
  ...photoFiles(),
  Qm7x: uminaMetadata("UMINA-2026-AG-01"),
  Qm8x: uminaMetadata("UMINA-2026-AU-03"),
  Qm9x: uminaMetadata("UMINA-2026-OP-01"),
  QmAchala1: achalaMetadata(),
});

const calls = {};

/**
 * display: [{ ts, event }]; nfts: { token: [nft] }; arrivals: { "token/serial": ts }
 * (default "1.0"); files: { cid: json | string | status number }.
 */
function mockDependencies({ display = defaultDisplay, nfts = defaultNfts(), arrivals = {}, files = defaultFiles() } = {}) {
  calls.urls = [];
  calls.gateway = [];
  calls.forTestnet = jest.fn();
  jest.doMock("dotenv", () => ({ __esModule: true, default: { config: jest.fn() } }));
  jest.doMock("@hashgraph/sdk", () => ({ ...actualSdk(), Client: { forTestnet: calls.forTestnet } }));
  const reply = (status, body) => ({
    ok: status === 200,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    arrayBuffer: async () => (Buffer.isBuffer(body) ? body : Buffer.from(String(body))),
  });
  global.fetch = jest.fn(async (url) => {
    calls.urls.push(url);
    if (!url.startsWith(MIRROR)) {
      const cid = url.slice(url.lastIndexOf("/") + 1);
      calls.gateway.push(cid);
      const file = files[cid];
      if (typeof file === "number") return reply(file, "");
      if (file === undefined) return reply(404, "");
      return reply(200, typeof file === "string" || Buffer.isBuffer(file) ? file : JSON.stringify(file));
    }
    const p = url.replace(MIRROR, "");
    let m;
    if ((m = /^\/api\/v1\/topics\/([\d.]+)\/messages/.exec(p))) {
      const list = m[1] === DISPLAY ? display : provenanceEvents.map((event, i) => ({ ts: `${i + 1}.0`, event }));
      return reply(200, {
        messages: list.map((e, i) => ({
          sequence_number: i + 1,
          consensus_timestamp: e.ts,
          message: Buffer.from(JSON.stringify(e.event)).toString("base64"),
        })),
        links: { next: null },
      });
    }
    if (/^\/api\/v1\/topics\/[\d.]+$/.test(p)) return reply(200, { deleted: false });
    if ((m = /^\/api\/v1\/tokens\/([\d.]+)\/nfts\/(\d+)\/transactions/.exec(p))) {
      return reply(200, {
        transactions: [{ consensus_timestamp: arrivals[`${m[1]}/${m[2]}`] ?? "1.0", receiver_account_id: TREASURY }],
        links: { next: null },
      });
    }
    if ((m = /^\/api\/v1\/tokens\/([\d.]+)\/nfts\?/.exec(p))) {
      return reply(200, { nfts: nfts[m[1]] ?? [], links: { next: null } });
    }
    return reply(404, {});
  });
}

const logs = () => console.log.mock.calls.map((c) => c.join(" ")).join("\n");
const errors = () => console.error.mock.calls.map((c) => c.join(" ")).join("\n");
const tables = () => console.table.mock.calls.map((c) => c[0]);

async function run(...args) {
  process.argv = ["node", "src/catalog/buildCatalog.js", ...args];
  await import("../src/catalog/buildCatalog.js");
  // The script runs on import and ends with a ✅, a dry-run line or an error.
  // It writes real files, so wait by time (up to 5 s), not by a count of turns.
  const until = Date.now() + 5000;
  while (Date.now() < until) {
    if (/✅ Wrote|Dry run:/.test(logs()) || console.error.mock.calls.length) break;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("buildCatalog.js", () => {
  const env = { ...process.env };
  const argv = [...process.argv];
  const fetchBefore = global.fetch;
  let dir;
  let file;

  beforeEach(() => {
    jest.resetModules();
    Object.assign(process.env, {
      NETWORK: "testnet",
      UMINA_TOKEN_ID: UMINA,
      ACHALA_TOKEN_ID: ACHALA,
      HCS_TOPIC_ID: PROVENANCE,
      HCS_DISPLAY_TOPIC_ID: DISPLAY,
      TREASURY_ID: TREASURY,
    });
    delete process.env.IPFS_GATEWAY;
    process.exitCode = undefined;
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "table").mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-"));
    file = path.join(dir, "catalog.json");
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...env };
    process.argv = argv;
    global.fetch = fetchBefore;
    process.exitCode = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("writes only what the Treasury has listed, with metadata, price and events; an Achala's stones in its metadata", async () => {
    mockDependencies();
    await run(dir);
    expect(errors()).toBe("");
    expect(process.exitCode).toBeUndefined();
    const catalog = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(catalog.network).toBe("testnet");
    expect(catalog.source).toMatchObject({ provenance_seq: 5, display_seq: 2, treasury_id: TREASURY, ipfs_gateway: GATEWAY });
    expect(catalog.schema_version).toBe(2);
    expect(catalog.items.map((i) => [i.kind, i.serial, i.item_id, i.price.amount])).toEqual([
      ["umina", 7, "UMINA-2026-AG-01", "45"],
      ["achala", 1, "ACHALA-2026-PE-02", "120"],
    ]);
    expect(catalog.items[0].metadata.properties.umina_id).toBe("UMINA-2026-AG-01");
    expect(catalog.items[0].events.map((e) => e.event.event)).toEqual(["COMPLIANCE", "MINT"]);
    expect(catalog.items[1].events.map((e) => e.seq)).toEqual([5]);
    expect("stones" in catalog.items[1]).toBe(false);
    expect(catalog.items[1].metadata.properties.uminas.map((s) => s.properties.umina_id)).toEqual(["UMINA-2026-AU-01"]);
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    // the summary names the Achala's stones; the unlisted ones are left out
    expect(tables()[0].map((r) => [r.item_id, r.stones])).toEqual([
      ["UMINA-2026-AG-01", undefined],
      ["ACHALA-2026-PE-02", catalog.items[1].metadata.properties.uminas[0].name],
    ]);
    const leftOut = tables()[1];
    expect(leftOut.map((r) => [r.serial, r.item_id, r.reason])).toEqual([
      [8, "UMINA-2026-AU-03", "not listed"],
      [9, "UMINA-2026-OP-01", "not listed"],
    ]);
    // read-only: no Hedera client, no transaction
    expect(calls.forTestnet).not.toHaveBeenCalled();
  });

  test("a second build reads no metadata again and differs only in built_at", async () => {
    mockDependencies();
    await run(dir);
    const first = JSON.parse(fs.readFileSync(file, "utf8"));
    jest.resetModules();
    console.log.mockClear();
    mockDependencies();
    await run(dir);
    expect(calls.gateway).toEqual([]);
    expect(logs()).toMatch("Metadata: 0 read through the gateway, 2 from the previous catalog.");
    expect(logs()).toMatch(`Photos: 0 read through the gateway and copied, 3 already in ${dir}/media.`);
    const second = JSON.parse(fs.readFileSync(file, "utf8"));
    expect({ ...second, built_at: "" }).toEqual({ ...first, built_at: "" });
  });

  test("--dry-run prints what would be in the catalog and writes nothing", async () => {
    mockDependencies();
    await run(dir, "--dry-run");
    expect(logs()).toMatch(/Dry run: would write 2 items/);
    expect(tables()[0].map((r) => r.item_id)).toEqual(["UMINA-2026-AG-01", "ACHALA-2026-PE-02"]);
    expect(fs.existsSync(file)).toBe(false);
    expect(logs()).toMatch(`Photos: 3 would be read through the gateway, 0 already in ${dir}/media.`);
    expect(fs.existsSync(path.join(dir, "media"))).toBe(false);
  });

  test("a gateway failure stops the build and leaves the old catalog", async () => {
    fs.writeFileSync(file, '{"old":true}');
    jest.spyOn(global, "setTimeout").mockImplementation((fn) => (fn(), 0));
    mockDependencies({ files: { ...defaultFiles(), Qm7x: 503 } });
    await run(dir);
    expect(errors()).toMatch("Catalog build failed");
    expect(errors()).toMatch("after 3 tries: HTTP 503");
    expect(process.exitCode).toBe(1);
    expect(fs.readFileSync(file, "utf8")).toBe('{"old":true}');
  });

  test("an item with metadata that is not valid or not JSON is left out, with a warning", async () => {
    const bad = uminaMetadata("UMINA-2026-AG-01");
    delete bad.properties.hs_code;
    mockDependencies({ files: { ...defaultFiles(), Qm7x: bad, QmAchala1: "<html>" } });
    await run(dir);
    expect(process.exitCode).toBeUndefined();
    expect(logs()).toMatch(/⚠️ {2}UMINA-2026-AG-01 \(0\.0\.2002\/7\) is left out: its metadata Qm7x is not valid/);
    expect(logs()).toMatch(/ACHALA-2026-PE-02 .* its metadata QmAchala1 is not JSON/);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).items).toEqual([]);
  });

  test("an item sold and returned is not listed by its old LISTED", async () => {
    mockDependencies({ arrivals: { [`${UMINA}/7`]: "20.0" } });
    await run(dir);
    const catalog = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(catalog.items.map((i) => i.item_id)).toEqual(["ACHALA-2026-PE-02"]);
    expect(tables()[1]).toContainEqual(
      expect.objectContaining({ serial: 7, reason: "not listed since it last arrived in the Treasury" }),
    );
  });

  test("an Achala needs no Umiña NFTs: it is listed with no Umiña token NFTs at all", async () => {
    const nfts = defaultNfts();
    nfts[UMINA] = [nft(7, BUYER), nft(8, BUYER)];
    mockDependencies({ nfts });
    await run(dir);
    expect(errors()).toBe("");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).items.map((i) => i.item_id)).toEqual(["ACHALA-2026-PE-02"]);
  });

  test("copies each photo once: a thumbnail and a display copy, WebP, fitted, transparency kept (#45)", async () => {
    mockDependencies();
    await run(dir);
    const catalog = JSON.parse(fs.readFileSync(file, "utf8"));
    // the agate, the pendant and its gold stone (in its metadata); the unlisted ones have none
    const uris = ["UMINA-2026-AG-01", "UMINA-2026-AU-01", "ACHALA-2026-PE-02"].map((id) => `ipfs://${photoCid(id)}`).sort();
    expect(Object.keys(catalog.media)).toEqual(uris);
    const agate = catalog.media[`ipfs://${photoCid("UMINA-2026-AG-01")}`];
    expect(agate).toEqual({
      thumb: `media/${photoCid("UMINA-2026-AG-01")}/thumb.webp`,
      display: `media/${photoCid("UMINA-2026-AG-01")}/display.webp`,
    });
    const thumb = await sharp(path.join(dir, agate.thumb)).metadata();
    const display = await sharp(path.join(dir, agate.display)).metadata();
    expect([thumb.format, thumb.width, thumb.height, thumb.hasAlpha]).toEqual(["webp", 400, 240, true]);
    expect([display.format, display.width, display.height, display.hasAlpha]).toEqual(["webp", 1080, 648, true]);
    expect(calls.gateway.filter((c) => c.startsWith("QmPhoto"))).toHaveLength(3);
    expect(fs.readdirSync(path.join(dir, "media", photoCid("UMINA-2026-AG-01")))).toEqual(["display.webp", "thumb.webp"]);
  });

  test("a photo that cannot be read gets no copy, with a warning; the build goes on", async () => {
    jest.spyOn(global, "setTimeout").mockImplementation((fn) => (fn(), 0));
    mockDependencies({ files: { ...defaultFiles(), [photoCid("UMINA-2026-AG-01")]: 503 } });
    await run(dir);
    expect(process.exitCode).toBeUndefined();
    expect(logs()).toMatch(/⚠️ {2}photo ipfs:\/\/QmPhotoUMINA2026AG01 has no copy \(the site loads it through the gateway\): .*HTTP 503/);
    const catalog = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(catalog.items).toHaveLength(2);
    expect(catalog.media[`ipfs://${photoCid("UMINA-2026-AG-01")}`]).toBeUndefined();
    expect(Object.keys(catalog.media)).toHaveLength(2);
  });

  // the agate with a 3D model and two PDFs; the gold stone in the pendant shares one of them
  const MODEL = Buffer.from("glTF fake model bytes");
  const PDF = Buffer.from("%PDF-1.7 fake receipt");
  const withFiles = (metadata, files) => ({ ...metadata, files });
  const modelFile = { uri: "ipfs://QmModelAG", type: "model/gltf-binary", metadata: { description: "3D scan" } };
  const receipt = { uri: "ipfs://QmReceipt", type: "application/pdf", metadata: { description: "Store receipt" } };
  const permit = { uri: "ipfs://QmPermit", type: "application/pdf", metadata: { description: "Permit" } };
  const otherPhoto = { uri: `ipfs://${photoCid("UMINA-2026-AG-01")}`, type: "image/png" };
  const filesWithDocuments = (extra = {}) => ({
    ...defaultFiles(),
    Qm7x: withFiles(uminaMetadata("UMINA-2026-AG-01"), [otherPhoto, modelFile, receipt, permit]),
    QmAchala1: achalaMetadata([receipt]),
    QmModelAG: MODEL,
    QmReceipt: PDF,
    QmPermit: PDF,
    ...extra,
  });

  test("copies each 3D model and PDF once, unchanged, as a file entry in media (#46)", async () => {
    mockDependencies({ files: filesWithDocuments() });
    await run(dir);
    expect(errors()).toBe("");
    const catalog = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(catalog.media["ipfs://QmModelAG"]).toEqual({ file: "media/QmModelAG/model.glb" });
    expect(catalog.media["ipfs://QmReceipt"]).toEqual({ file: "media/QmReceipt/document.pdf" });
    expect(catalog.media["ipfs://QmPermit"]).toEqual({ file: "media/QmPermit/document.pdf" });
    expect(fs.readFileSync(path.join(dir, "media/QmModelAG/model.glb"))).toEqual(MODEL);
    expect(fs.readFileSync(path.join(dir, "media/QmReceipt/document.pdf"))).toEqual(PDF);
    // the receipt is in the agate and in the pendant's stone, and read once; photos keep their two copies
    expect(calls.gateway.filter((c) => c === "QmReceipt")).toHaveLength(1);
    expect(Object.keys(catalog.media[`ipfs://${photoCid("UMINA-2026-AG-01")}`])).toEqual(["thumb", "display"]);
    expect(logs()).toMatch(`Models and documents: 3 read through the gateway and copied, 0 already in ${dir}/media.`);
    expect(logs()).toMatch(new RegExp(`${dir}/media holds \\d+\\.\\d MB\\.`));
    expect(fs.readdirSync(path.join(dir, "media/QmReceipt"))).toEqual(["document.pdf"]);

    // a second build reads nothing from the gateway
    jest.resetModules();
    console.log.mockClear();
    mockDependencies({ files: filesWithDocuments() });
    await run(dir);
    expect(calls.gateway).toEqual([]);
    expect(logs()).toMatch(`Models and documents: 0 read through the gateway and copied, 3 already in ${dir}/media.`);
  });

  test("--dry-run counts the models and documents it would read and writes none", async () => {
    mockDependencies({ files: filesWithDocuments() });
    await run(dir, "--dry-run");
    expect(logs()).toMatch(`Models and documents: 3 would be read through the gateway, 0 already in ${dir}/media.`);
    expect(logs()).toMatch(`${dir}/media holds 0.0 MB now.`);
    expect(calls.gateway.filter((c) => /^Qm(Model|Receipt|Permit)/.test(c))).toEqual([]);
    expect(fs.existsSync(path.join(dir, "media"))).toBe(false);
  });

  test("a model or document that cannot be read gets no copy, with a warning; the build goes on", async () => {
    jest.spyOn(global, "setTimeout").mockImplementation((fn) => (fn(), 0));
    mockDependencies({ files: filesWithDocuments({ QmPermit: 503 }) });
    await run(dir);
    expect(process.exitCode).toBeUndefined();
    expect(logs()).toMatch(/⚠️ {2}file ipfs:\/\/QmPermit \(application\/pdf\) has no copy \(the site loads it through the gateway\): .*HTTP 503/);
    const catalog = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(catalog.media["ipfs://QmPermit"]).toBeUndefined();
    expect(catalog.media["ipfs://QmReceipt"]).toEqual({ file: "media/QmReceipt/document.pdf" });
    expect(fs.existsSync(path.join(dir, "media/QmPermit"))).toBe(false);
  });

  test("IPFS_GATEWAY changes the gateway", async () => {
    process.env.IPFS_GATEWAY = "https://ua.example/ipfs";
    mockDependencies();
    await run(dir, "--dry-run");
    expect(calls.urls.filter((u) => u.startsWith("https://ua.example/ipfs/"))).toHaveLength(2);
  });

  test("refuses a missing folder or environment before reading anything", async () => {
    mockDependencies();
    await run();
    expect(errors()).toMatch("give the folder to write catalog.json to");
    jest.resetModules();
    console.error.mockClear();
    delete process.env.TREASURY_ID;
    mockDependencies();
    await run(dir);
    expect(errors()).toMatch("TREASURY_ID is not set");
    expect(calls.urls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});
