import { jest } from "@jest/globals";
import fs from "fs";
import os from "os";
import path from "path";
import { mintSteps as umina } from "../src/mint/umina.js";
import { mintSteps as achala } from "../src/mint/achala.js";
import { pinAndMint } from "../src/mint/publish.js";

// The steps of mintNFT.js that differ by token class, and pinAndMint
// (umina-achala-chain#34). The whole script is tested in mintNFT.script.test.js.

const read = (file) => JSON.parse(fs.readFileSync(`json/${file}`, "utf8"));

const piece = (properties = {}) => ({
  properties: {
    achala_id: "ACHALA-2026-RI-01",
    piece_type: "ring",
    artisan_rna: "RNA-1",
    vendor_ruc: "20100066603",
    hs_code: "7113.11",
    uminas: [
      { properties: { umina_id: "UMINA-2026-CH-01", stone_type: "chrysocolla" } },
      { properties: { umina_id: "UMINA-2026-AM-02", stone_type: "amethyst" } },
    ],
    ...properties,
  },
});

describe("mint steps of an Umiña (umina.js)", () => {
  test("changes nothing before the checks and has no ledger checks", async () => {
    const metadata = { properties: { umina_id: "UMINA-2026-CH-03" } };
    expect(umina.fill(metadata, { UMINA_TOKEN_ID: "0.0.5005" })).toBe(metadata);
    expect(umina.inputProblems(metadata, {})).toEqual([]);
    expect(await umina.checkLedger(metadata, [], {}, "0.0.5005")).toEqual({ problems: [], context: {} });
    expect(umina.mintFields(metadata)).toEqual({});
    expect(umina.mintFailureNote(metadata)).toBeNull();
  });

  test("COMPLIANCE has the stone's type, RUC, concession, REINFO and HS code only", () => {
    const properties = {
      stone_type: "chrysocolla",
      vendor_ruc: "20100066603",
      mining_concession: "010000123",
      reinfo_id: "10123456789",
      hs_code: "7103.99",
      origin: "Arequipa",
    };
    expect(umina.complianceFields(properties)).toEqual({
      stone_type: "chrysocolla",
      vendor_ruc: "20100066603",
      mining_concession: "010000123",
      reinfo_id: "10123456789",
      hs_code: "7103.99",
    });
  });
});

describe("mint steps of an Achala (achala.js, umina-achala/umina-achala-web#144)", () => {
  test("changes nothing before the checks and checks nothing about its stones on the ledger", async () => {
    const metadata = piece();
    expect(achala.fill(metadata, { UMINA_TOKEN_ID: "0.0.5005" })).toBe(metadata);
    expect(achala.inputProblems(metadata, {}, { imagesOnly: true })).toEqual([]);
    expect(await achala.checkLedger(metadata, [], {}, "0.0.6006")).toEqual({ problems: [], context: {} });
  });

  test("one COMPLIANCE for the piece, with a stone count and no stone IDs; MINT lists no stones", () => {
    expect(achala.complianceFields(piece().properties)).toEqual({
      piece_type: "ring",
      artisan_rna: "RNA-1",
      vendor_ruc: "20100066603",
      hs_code: "7113.11",
      stone_count: 2,
    });
    expect(achala.mintFields(piece())).toEqual({});
    expect(achala.mintFailureNote(piece())).toBeNull();
  });

  test.each(["achala-example_1.json", "achala-example_2.json"])(
    "names and attributes of the piece and each stone are those of %s",
    (file) => {
      const example = read(file);
      const built = achala.withName(achala.withAttributes(example));
      expect(built.name).toBe(example.name);
      expect(built.attributes).toEqual(example.attributes);
      expect(built.properties.uminas.map((s) => [s.name, s.attributes])).toEqual(
        example.properties.uminas.map((s) => [s.name, s.attributes]),
      );
    },
  );
});

describe("pinAndMint (publish.js)", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "umina-publish-"));
    jest.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    delete global.fetch;
    jest.restoreAllMocks();
  });

  const mint = () => {
    const file = path.join(dir, "01-master.jpg");
    fs.writeFileSync(file, "jpeg");
    const asset = { file, mime: "image/jpeg" };
    return {
      stoneId: "UMINA-2026-CH-03",
      metadata: { name: "Chrysocolla", properties: { umina_id: "UMINA-2026-CH-03" } },
      images: [],
      documents: [],
      // The same file twice is pinned once
      assets: [asset, asset],
      tokenId: "0.0.5005",
      supplyKey: null,
      jwt: "jwt",
    };
  };

  test("when the metadata pin fails, the error lists the file pins already made", async () => {
    global.fetch = jest.fn(async (url) =>
      url.endsWith("pinFileToIPFS")
        ? { ok: true, json: async () => ({ IpfsHash: "QmFile1" }) }
        : { ok: false, status: 500, text: async () => "pinata says no" },
    );
    const error = await pinAndMint({}, mint()).catch((err) => err);
    expect(error.message).toBe("Pinata pin failed: 500 pinata says no");
    expect(error.pinnedCids).toEqual(["QmFile1"]);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  test("a thrown value that is not an Error still carries the pins", async () => {
    global.fetch = jest.fn(async () => {
      throw "network down";
    });
    const error = await pinAndMint({}, mint()).catch((err) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe("network down");
    expect(error.pinnedCids).toEqual([]);
  });
});
