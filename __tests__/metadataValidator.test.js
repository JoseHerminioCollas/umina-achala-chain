import fs from "fs";
import { classOfMetadata, validateMetadata } from "../src/mint/metadataValidator.js";
import { withPlaceholderAssets } from "../src/mint/lib.js";

// The json/ examples are pinned metadata (mint output), with image and files
const read = (file) => JSON.parse(fs.readFileSync(`./json/${file}`, "utf8"));
const load = () => read("umina-example_1.json");
const messages = (result) => (result.errors ?? []).map((e) => `${e.instancePath} ${e.message}`);

describe("validateMetadata", () => {
  test.each(["umina-example_1.json", "umina-example_2.json"])("accepts %s", (file) => {
    expect(validateMetadata(read(file))).toEqual({ valid: true, errors: null });
  });

  test.each([
    "umina_id",
    "hs_code",
    "jurisdiction",
    "legal_uri",
    "vendor_name",
    "vendor_ruc",
    "mining_concession",
    "reinfo_id",
  ])("rejects metadata missing required property %s", (field) => {
    const metadata = load();
    delete metadata.properties[field];
    const { valid, errors } = validateMetadata(metadata);
    expect(valid).toBe(false);
    expect(JSON.stringify(errors)).toContain(field);
  });

  test("rejects a stone_id instead of a umina_id (umina-achala/umina-achala-web#144)", () => {
    const metadata = load();
    metadata.properties.stone_id = metadata.properties.umina_id;
    delete metadata.properties.umina_id;
    expect(messages(validateMetadata(metadata))).toContain("/properties must have required property 'umina_id'");
  });

  test("rejects an empty vendor_name or creator (umina-achala-chain#31)", () => {
    const noName = load();
    noName.properties.vendor_name = "";
    expect(validateMetadata(noName).valid).toBe(false);
    const noCreator = load();
    noCreator.creator = "";
    expect(validateMetadata(noCreator).valid).toBe(false);
  });

  test("rejects a legal_uri that is not a URI", () => {
    const metadata = load();
    metadata.properties.legal_uri = "not a uri";
    expect(validateMetadata(metadata).valid).toBe(false);
  });

  test("rejects metadata with no properties object", () => {
    const metadata = load();
    delete metadata.properties;
    expect(validateMetadata(metadata).valid).toBe(false);
  });

  test("a group has count (2 or more) and total_carats together", () => {
    const metadata = load();
    metadata.properties.count = 12;
    expect(messages(validateMetadata(metadata))).toContain(
      "/properties must have property total_carats when property count is present",
    );
    metadata.properties.total_carats = 1.8;
    expect(validateMetadata(metadata).valid).toBe(true);
    metadata.properties.count = 1;
    expect(messages(validateMetadata(metadata))).toContain("/properties/count must be >= 2");
  });
});

describe("Achala metadata (umina-achala/umina-achala-web#144)", () => {
  const achala = () => read("achala-example_1.json");
  const stone = (m, i) => m.properties.uminas[i];

  test.each(["achala-example_1.json", "achala-example_2.json"])("accepts %s", (file) => {
    expect(validateMetadata(read(file), "achala")).toEqual({ valid: true, errors: null });
  });

  test("the class comes from the ID field", () => {
    expect(classOfMetadata(achala())).toBe("achala");
    expect(classOfMetadata(load())).toBe("umina");
    expect(classOfMetadata({ properties: { achala_id: "ACHALA-2026-RI-01" } })).toBe("achala");
    expect(classOfMetadata({ properties: { umina_id: "UMINA-2026-CH-03" } })).toBe("umina");
  });

  test("an Achala does not pass the Umiña schema, nor an Umiña the Achala one", () => {
    expect(validateMetadata(achala(), "umina").valid).toBe(false);
    expect(validateMetadata(load(), "achala").valid).toBe(false);
  });

  test("needs at least one stone, an artisan and a piece type; the old fields are gone", () => {
    const m = achala();
    m.properties.uminas = [];
    delete m.properties.artisan_rna;
    m.properties.piece_type = "crown";
    expect(messages(validateMetadata(m, "achala"))).toEqual(
      expect.arrayContaining([
        "/properties/uminas must NOT have fewer than 1 items",
        "/properties must have required property 'artisan_rna'",
        "/properties/piece_type must be equal to one of the allowed values",
      ]),
    );
    const old = achala();
    old.properties.stone_id = old.properties.achala_id;
    delete old.properties.achala_id;
    expect(messages(validateMetadata(old, "achala"))).toContain("/properties must have required property 'achala_id'");
  });

  test("has no limit on the number of stones", () => {
    const m = achala();
    m.properties.uminas = Array.from({ length: 40 }, (_, i) => {
      const s = structuredClone(stone(achala(), 3));
      s.properties.umina_id = `UMINA-2026-RH-${String(i + 10).padStart(2, "0")}`;
      return s;
    });
    expect(validateMetadata(m, "achala").valid).toBe(true);
  });

  test("checks each stone like an Umiña: its schema, stone type and RUC check digit", () => {
    const m = achala();
    delete stone(m, 0).properties.mining_concession;
    stone(m, 1).properties.vendor_ruc = "20999887760";
    stone(m, 2).properties.stone_type = "ammonite";
    expect(messages(validateMetadata(m, "achala"))).toEqual(
      expect.arrayContaining([
        "/properties/uminas/0/properties must have required property 'mining_concession'",
        '/properties/uminas/1/properties/vendor_ruc "20999887760" is not a valid RUC: its check digit does not match',
        expect.stringMatching(/^\/properties\/uminas\/2\/properties properties.stone_type "ammonite" is a fossil/),
      ]),
    );
  });

  test("checks the piece's own RUC check digit", () => {
    const m = achala();
    m.properties.vendor_ruc = "20999887760";
    expect(messages(validateMetadata(m, "achala"))).toContain(
      '/properties/vendor_ruc "20999887760" is not a valid RUC: its check digit does not match',
    );
  });

  test("refuses a stone listed twice", () => {
    const m = achala();
    m.properties.uminas.push(structuredClone(stone(m, 0)));
    expect(messages(validateMetadata(m, "achala"))).toContain("/properties properties.uminas[5] lists UMINA-2026-CH-05 twice");
  });

  test("a group of stones needs count and total_carats together", () => {
    const m = achala();
    delete stone(m, 4).properties.total_carats;
    expect(messages(validateMetadata(m, "achala"))).toContain(
      "/properties/uminas/4/properties must have property total_carats when property count is present",
    );
  });

  test("a certificate's document is one of the stone's own files", () => {
    const m = achala();
    const opal = stone(m, 2);
    opal.files = opal.files.filter((f) => f.uri !== opal.properties.certifications[0].document);
    expect(messages(validateMetadata(m, "achala"))).toContain(
      "/properties/uminas/2/properties properties.certifications[0].document ipfs://QmExampleOpalALabReportPdf is not one of the files",
    );
  });

  test("a mounting material is free text; its document is one of the Achala's files", () => {
    const m = achala();
    m.properties.mounting_materials.push({ type: "macramé" });
    expect(validateMetadata(m, "achala").valid).toBe(true);
    m.files = [];
    expect(messages(validateMetadata(m, "achala"))).toContain(
      "/properties properties.mounting_materials[0].document ipfs://QmExampleAchalaBGoldInvoicePdf is not one of the Achala's files",
    );
    const empty = achala();
    empty.properties.mounting_materials = [{ type: "" }];
    expect(messages(validateMetadata(empty, "achala"))).toContain(
      "/properties/mounting_materials/0/type must NOT have fewer than 1 characters",
    );
  });

  test("needs at least one mounting material: a stone with no mounting is an Umiña (umina-achala-chain#51)", () => {
    const none = achala();
    delete none.properties.mounting_materials;
    expect(messages(validateMetadata(none, "achala"))).toContain("/properties must have required property 'mounting_materials'");
    const empty = achala();
    empty.properties.mounting_materials = [];
    expect(messages(validateMetadata(empty, "achala"))).toContain("/properties/mounting_materials must NOT have fewer than 1 items");
  });

  test("input metadata passes with placeholders: each stone's photos and documents, and the built names", () => {
    const m = achala();
    delete m.name;
    delete m.image;
    delete m.files;
    m.main_image = { file: "../testnet/achala_c1.png", description: "Side view" };
    m.documents = [{ file: "../testnet/achala_b_gold-invoice.pdf", description: "Gold invoice" }];
    delete m.properties.mounting_materials[0].document;
    m.properties.uminas = m.properties.uminas.map(({ name: _n, image: _i, files: _f, ...rest }) => ({
      ...rest,
      properties: { ...rest.properties, certifications: undefined },
      main_image: { file: "../testnet/opal_a1.png", description: "Front view" },
      documents: [{ file: "../testnet/opal_a_store-receipt.pdf", description: "Store receipt" }],
    }));
    m.properties.uminas.forEach((s) => delete s.properties.certifications);
    const filled = withPlaceholderAssets(m);
    expect(filled.name).toBe("Ring, chrysocolla, gold, opal and rhodonite in gold · ACHALA-2026-RI-01");
    expect(filled.properties.uminas.map((s) => s.name)).toEqual(["Chrysocolla", "Gold", "Opal", "Rhodonite", "Chrysocolla × 12"]);
    expect(filled.properties.uminas[0].files).toEqual([
      { uri: "ipfs://pending", type: "application/pdf", metadata: { description: "Store receipt" } },
    ]);
    expect(validateMetadata(filled, "achala")).toEqual({ valid: true, errors: null });
  });
});
