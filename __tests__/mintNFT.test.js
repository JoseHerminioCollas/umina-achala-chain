import fs from "fs";
import { validateMetadata } from "../src/mint/metadataValidator.js";
import { withPlaceholderAssets } from "../src/mint/lib.js";

describe("mintNFT.js workflow", () => {
  test("validates metadata JSON against schema", () => {
    // An input file (no image, files or name), checked with placeholders as the mint does
    const { name: _name, image: _image, type: _type, files: _files, ...input } = JSON.parse(
      fs.readFileSync("./json/umina-example_1.json", "utf8"),
    );
    const metadata = withPlaceholderAssets(input);
    const { valid, errors } = validateMetadata(metadata);
    expect(valid).toBe(true);
    expect(errors).toBeNull();
  });
});
