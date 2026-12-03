import fs from "fs";
import os from "os";
import path from "path";
import { metadataFromForm, writeGeneratedMetadata } from "../src/mint/formPost.js";

const template = JSON.parse(fs.readFileSync("json/umina-template.json", "utf8"));
const example = JSON.parse(fs.readFileSync("json/umina-example_1.json", "utf8"));
const stoneSchema = JSON.parse(fs.readFileSync("schema/stone-schema.json", "utf8"));
const achalaTemplate = JSON.parse(fs.readFileSync("json/achala-template.json", "utf8"));
const achalaExample = JSON.parse(fs.readFileSync("json/achala-example_1.json", "utf8"));
const achalaSchema = JSON.parse(fs.readFileSync("schema/hip412-achala-schema.json", "utf8"));
const base = path.join(os.tmpdir(), "form-post");

const form = () => ({
  description: "A stone",
  umina_id: "UMINA-2026-CH-99",
  hs_code: "7103.99.00.00",
  attributes: { "Stone Type": "Chrysocolla", "Weight": "8.7 carats" },
  images: [{ file: "a.jpg", description: "Front" }],
  documents: [{ file: "docs/r.pdf", description: "Receipt" }],
});

describe("metadataFromForm", () => {
  test("takes the fixed fields from the template and the rest from the post", () => {
    const metadata = metadataFromForm(form(), template, base);
    expect(metadata).not.toHaveProperty("name"); // built by the mint (#38)
    expect(metadata.description).toBe("A stone");
    expect(metadata.creator).toBe(template.creator);
    expect(metadata.format).toBe(template.format);
    expect(metadata.metadata_version).toBe(template.metadata_version);
  });

  test("the post sets creator, not under properties (umina-achala-chain#31)", () => {
    const metadata = metadataFromForm({ ...form(), creator: "Taller Ejemplo" }, template, base);
    expect(metadata.creator).toBe("Taller Ejemplo");
    expect(metadata.properties).not.toHaveProperty("creator");
    expect(metadataFromForm({ ...form(), creator: "" }, template, base).creator).toBe(template.creator);
  });

  test("puts every other field under properties", () => {
    const metadata = metadataFromForm(form(), template, base);
    expect(metadata.properties).toEqual({
      umina_id: "UMINA-2026-CH-99",
      hs_code: "7103.99.00.00",
    });
  });

  test("does not inherit compliance values from the template", () => {
    const { properties } = metadataFromForm(form(), template, base);
    expect(properties.reinfo_id).toBeUndefined();
    expect(properties.vendor_ruc).toBeUndefined();
  });

  test("turns the attributes map into trait_type/value pairs", () => {
    const { attributes } = metadataFromForm(form(), template, base);
    expect(attributes).toEqual([
      { trait_type: "Stone Type", value: "Chrysocolla" },
      { trait_type: "Weight", value: "8.7 carats" },
    ]);
  });

  test("makes upload paths absolute against the post's folder", () => {
    const metadata = metadataFromForm(form(), template, base);
    expect(metadata.images).toEqual([{ file: path.join(base, "a.jpg"), description: "Front" }]);
    expect(metadata.documents).toEqual([
      { file: path.join(base, "docs/r.pdf"), description: "Receipt" },
    ]);
  });

  test("removes fields the post left empty or null, at every depth", () => {
    const post = { ...form(), reinfo_id: "", vendor_ruc: null, export_status: { is_exported: false, export_permit_id: "" } };
    const { properties } = metadataFromForm(post, template, base);
    expect(properties).not.toHaveProperty("reinfo_id");
    expect(properties).not.toHaveProperty("vendor_ruc");
    expect(properties.export_status).toEqual({ is_exported: false });
  });

  test("keeps false and 0, and drops an object that ends up empty", () => {
    const post = { ...form(), sunafil_payroll_verified: false, export_status: { current_location: "" } };
    const { properties } = metadataFromForm(post, template, base);
    expect(properties.sunafil_payroll_verified).toBe(false);
    expect(properties).not.toHaveProperty("export_status");
  });

  test("skips attributes with an empty value", () => {
    const post = { ...form(), attributes: { "Stone Type": "Chrysocolla", "Mounted By": "" } };
    expect(metadataFromForm(post, template, base).attributes).toEqual([
      { trait_type: "Stone Type", value: "Chrysocolla" },
    ]);
  });

  test("handles a post with no attributes, images or documents", () => {
    const metadata = metadataFromForm({ name: "S", umina_id: "UMINA-2026-CH-01" }, template, base);
    expect(metadata.attributes).toEqual([]);
    expect(metadata.images).toEqual([]);
    expect(metadata.documents).toEqual([]);
  });
});

describe("writeGeneratedMetadata", () => {
  test("writes <outDir>/<umina_id>.json and creates the folder", () => {
    const outDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gen-")), "nested");
    const file = writeGeneratedMetadata(metadataFromForm(form(), template, base), outDir);

    expect(file).toBe(path.join(outDir, "UMINA-2026-CH-99.json"));
    expect(JSON.parse(fs.readFileSync(file, "utf8")).properties.umina_id).toBe("UMINA-2026-CH-99");
  });

  test.each([undefined, "../escape", "a/b"])("refuses a umina_id of %s", (uminaId) => {
    const metadata = { properties: { umina_id: uminaId } };
    expect(() => writeGeneratedMetadata(metadata, os.tmpdir())).toThrow(/cannot name the metadata file/);
  });
});

describe("json/umina-template.json", () => {
  test("has every property the stone schema lists and every property in umina-example_1.json", () => {
    const names = [
      ...Object.keys(stoneSchema.properties),
      ...Object.keys(example.properties),
    ];
    names.forEach((name) => expect(template.properties).toHaveProperty(name));
  });

  test("holds the fixed fields and no values the form supplies", () => {
    expect(template.creator).toBe(example.creator);
    expect(template.format).toBe(example.format);
    expect(template.metadata_version).toBe(example.metadata_version);
    expect(template.name).toBeNull();
    expect(template.description).toBeNull();
    const leaves = (value) =>
      value && typeof value === "object" ? Object.values(value).flatMap(leaves) : [value];
    expect(leaves(template.properties).every((leaf) => leaf === null)).toBe(true);
  });

  test("has no image or files, which are set at mint time", () => {
    expect(template).not.toHaveProperty("image");
    expect(template).not.toHaveProperty("files");
  });
});

describe("json/achala-template.json (umina-achala/umina-achala-web#144)", () => {
  test("has every property the Achala schema lists and every property in achala-example_1.json", () => {
    const names = [
      ...Object.keys(achalaSchema.properties.properties.properties),
      ...Object.keys(achalaExample.properties),
    ];
    names.forEach((name) => expect(achalaTemplate.properties).toHaveProperty(name));
    expect(achalaTemplate.properties).not.toHaveProperty("stone_id");
    expect(achalaTemplate.properties).not.toHaveProperty("stones");
    expect(achalaTemplate.properties).not.toHaveProperty("metals");
  });
});

describe("an Achala's post (umina-achala/umina-achala-web#144)", () => {
  const post = () => ({
    description: "A ring",
    achala_id: "ACHALA-2026-RI-99",
    piece_type: "ring",
    uminas: [
      {
        description: "The center stone",
        umina_id: "UMINA-2026-OP-99",
        stone_type: "opal",
        reinfo_id: "",
        certifications: [{ issuer: "Lab", document: "opal_lab.pdf" }],
        attributes: { Weight: "1.2 carats", Grading: "" },
        main_image: { file: "opal.png", description: "Front" },
        documents: [{ file: "opal_lab.pdf", description: "Lab report" }],
      },
      { umina_id: "UMINA-2026-CH-98", stone_type: "chrysocolla", count: 12, total_carats: 1.8 },
    ],
    mounting_materials: [{ type: "gold", fineness: "18k", document: "gold.pdf" }, { type: "macramé" }],
    main_image: { file: "ring.png", description: "Side view" },
    documents: [{ file: "gold.pdf", description: "Gold invoice" }],
  });

  test("each stone is filled like an Umiña post: properties, attributes, uploads", () => {
    const { properties } = metadataFromForm(post(), achalaTemplate, base);
    expect(properties.achala_id).toBe("ACHALA-2026-RI-99");
    const [opal, group] = properties.uminas;
    expect(opal).toEqual({
      description: "The center stone",
      properties: {
        umina_id: "UMINA-2026-OP-99",
        stone_type: "opal",
        certifications: [{ issuer: "Lab", document: path.join(base, "opal_lab.pdf") }],
      },
      attributes: [{ trait_type: "Weight", value: "1.2 carats" }],
      main_image: { file: path.join(base, "opal.png"), description: "Front" },
      images: [],
      documents: [{ file: path.join(base, "opal_lab.pdf"), description: "Lab report" }],
    });
    expect(group.properties).toEqual({ umina_id: "UMINA-2026-CH-98", stone_type: "chrysocolla", count: 12, total_carats: 1.8 });
    expect(group).not.toHaveProperty("main_image");
  });

  test("a mounting material's document names a file of the post", () => {
    const { properties } = metadataFromForm(post(), achalaTemplate, base);
    expect(properties.mounting_materials).toEqual([
      { type: "gold", fineness: "18k", document: path.join(base, "gold.pdf") },
      { type: "macramé" },
    ]);
  });

  test("writes <outDir>/<achala_id>.json", () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "gen-"));
    const file = writeGeneratedMetadata(metadataFromForm(post(), achalaTemplate, base), outDir);
    expect(file).toBe(path.join(outDir, "ACHALA-2026-RI-99.json"));
  });
});
