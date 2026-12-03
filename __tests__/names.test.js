import fs from "fs";
import { achalaName, builtName, nameProblems, stoneName, typedNameProblem, uminaName } from "../src/mint/names.js";
import { withPlaceholderAssets } from "../src/mint/lib.js";

// The NFT name, built by the mint (umina-achala-chain#38; umina-achala/umina-achala-web#144)

describe("uminaName", () => {
  test("the stone type's English name and the umina_id, no # number", () => {
    expect(uminaName({ stone_type: "chrysocolla", umina_id: "UMINA-2026-CH-01" })).toBe("Chrysocolla · UMINA-2026-CH-01");
    expect(uminaName({ stone_type: "opal", umina_id: "UMINA-2026-OP-01" })).toBe("Opal · UMINA-2026-OP-01");
  });
});

describe("stoneName", () => {
  test("a stone inside an Achala is its type only; a group adds × count", () => {
    expect(stoneName({ stone_type: "opal", umina_id: "UMINA-2026-OP-01" })).toBe("Opal");
    expect(stoneName({ stone_type: "chrysocolla", count: 12, total_carats: 1.8 })).toBe("Chrysocolla × 12");
  });
});

describe("achalaName", () => {
  const stone = (stone_type) => ({ properties: { stone_type } });
  const piece = (fields) => ({ achala_id: "ACHALA-2026-PE-01", piece_type: "pendant", ...fields });

  test("piece type, its stones and its mounting", () => {
    const properties = piece({ uminas: [stone("chrysocolla")], mounting_materials: [{ type: "silver", fineness: "950" }] });
    expect(achalaName(properties)).toBe("Pendant, chrysocolla in silver · ACHALA-2026-PE-01");
  });

  test("several stones, each type once; a gold nugget is one of the stones", () => {
    const properties = piece({
      piece_type: "ring",
      achala_id: "ACHALA-2026-RI-01",
      uminas: [stone("chrysocolla"), stone("gold"), stone("quartz"), stone("chrysocolla")],
      mounting_materials: [{ type: "gold", fineness: "18k" }],
    });
    expect(achalaName(properties)).toBe("Ring, chrysocolla, gold and quartz in gold · ACHALA-2026-RI-01");
  });

  test("a mounting material is free text, named as written in lower case", () => {
    const properties = piece({ uminas: [stone("opal")], mounting_materials: [{ type: "Macramé" }, { type: "silver" }] });
    expect(achalaName(properties)).toBe("Pendant, opal in macramé and silver · ACHALA-2026-PE-01");
  });
});

describe("builtName and withPlaceholderAssets", () => {
  test("chooses the class by the ID field", () => {
    expect(builtName({ properties: { stone_type: "opal", umina_id: "UMINA-2026-OP-01" } })).toBe("Opal · UMINA-2026-OP-01");
    expect(builtName({ properties: { piece_type: "ring", achala_id: "ACHALA-2026-RI-01" } })).toBe("Ring · ACHALA-2026-RI-01");
  });

  test("the placeholder metadata carries the built name, as the mint would", () => {
    const metadata = { properties: { stone_type: "opal", umina_id: "UMINA-2026-OP-01" } };
    expect(withPlaceholderAssets(metadata).name).toBe("Opal · UMINA-2026-OP-01");
  });
});

describe("nameProblems: pinned metadata has the built names", () => {
  const read = (file) => JSON.parse(fs.readFileSync(`json/${file}`, "utf8"));

  test.each(["umina-example_1.json", "umina-example_2.json", "achala-example_1.json", "achala-example_2.json"])(
    "%s has the names the mint builds",
    (file) => {
      expect(nameProblems(read(file), file)).toEqual([]);
    },
  );

  test("refuses another name for the item or for a stone in an Achala", () => {
    const m = read("achala-example_1.json");
    m.name = "Ring";
    m.properties.uminas[2].name = "Opal · UMINA-2026-OP-01";
    expect(nameProblems(m, "a.json")).toEqual([
      'a.json: name "Ring" should be "Ring, chrysocolla, gold, opal and rhodonite in gold · ACHALA-2026-RI-01", the name the mint builds',
      `a.json: properties.uminas[2].name "Opal · UMINA-2026-OP-01" should be "Opal", the stone's type`,
    ]);
  });
});

describe("typedNameProblem", () => {
  test("refuses a typed name in input and accepts none, null or empty", () => {
    expect(typedNameProblem({ name: "Umiña Stone #99" }, "post.json")).toContain('post.json has a name ("Umiña Stone #99")');
    expect(typedNameProblem({}, "post.json")).toBeNull();
    expect(typedNameProblem({ name: null }, "post.json")).toBeNull();
    expect(typedNameProblem({ name: "" }, "post.json")).toBeNull();
  });
});
