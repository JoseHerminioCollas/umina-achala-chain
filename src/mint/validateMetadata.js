/**
 * Stand-alone validator for HIP-412 Umiña or Achala metadata: the schema plus
 * the stone type and RUC checks (see metadataValidator.js). The class comes
 * from the ID field: properties.achala_id is an Achala, anything else an
 * Umiña.
 *
 * - Pinned metadata (it has `image` and `files`, like the json/ examples)
 *   has its names, which must be the ones the mint builds.
 * - Input metadata (main_image, images, documents) has no name; image, files
 *   and the names are filled in at mint time, so it is checked with
 *   placeholders.
 *
 * Usage: node src/mint/validateMetadata.js json/umina-example_1.json
 */
import fs from "fs";
import { withPlaceholderAssets } from "./lib.js";
import { nameProblems, typedNameProblem } from "./names.js";
import { classOfMetadata, validateMetadata } from "./metadataValidator.js";
import { TOKEN_CLASSES } from "../token/lib.js";

const filePath = process.argv[2];
if (!filePath) {
  console.error("❌ Please provide a JSON file path");
  process.exit(1);
}

const metadata = JSON.parse(fs.readFileSync(filePath, "utf8"));
const pinned = typeof metadata.image === "string" && Array.isArray(metadata.files);
const named = pinned ? nameProblems(metadata, filePath) : [typedNameProblem(metadata, filePath)].filter(Boolean);
if (named.length) {
  named.forEach((problem) => console.error(`❌ ${problem}`));
  process.exit(1);
}
const tokenClass = classOfMetadata(metadata);
const { valid, errors } = validateMetadata(pinned ? metadata : withPlaceholderAssets(metadata), tokenClass);

if (valid) {
  console.log(`✅ ${TOKEN_CLASSES[tokenClass].name} metadata JSON is valid.`);
} else {
  console.error("❌ Validation failed:", errors);
  process.exit(1);
}
