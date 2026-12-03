/**
 * @file mint/lib.js
 * @description Command line, environment checks, item ID check and the
 * Pinata pin used by mintNFT.js, kept apart from it so they can be tested
 * without a network.
 */

import fs from "fs";
import path from "path";
import { parseArgs } from "util";
import { envProblems } from "../env.js";
import { submitKeyProblem } from "../hcs.js";
import { MAX_OTHER_IMAGES } from "./images.js";
import { builtName, stoneName } from "./names.js";
import { itemIdOf, TOKEN_CLASSES, tokenClassProblem } from "../token/lib.js";

/** The ID pattern of a class: <idPrefix>-YYYY-XX-NN, e.g. UMINA-2026-CH-03. */
export function stoneIdPattern(idPrefix) {
  return new RegExp(`^${idPrefix}-\\d{4}-[A-Z]{2}-\\d{2,}$`);
}

/** What differs between minting an Umiña and an Achala (config/umina.js, config/achala.js). */
export const MINT_CLASSES = Object.fromEntries(
  Object.entries(TOKEN_CLASSES).map(([key, { template, idField, idPrefix, idExample }]) => [
    key,
    { template, idField, idPattern: stoneIdPattern(idPrefix), idExample },
  ]),
);


const MINT_OPTIONS = {
  form: { type: "string" },
  out: { type: "string" },
  token: { type: "string" },
  force: { type: "boolean" },
  "dry-run": { type: "boolean" },
  "images-only": { type: "boolean" },
};

/**
 * Parses the command line of mintNFT.js:
 * [metadata-file | --form post-file] [--token umina|achala] [--out dir]
 * [--force] [--dry-run | --images-only]. Returns the input and a list of
 * problems; usable only when it is empty.
 */
export function parseMintArgs(argv) {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({ args: argv, options: MINT_OPTIONS, allowPositionals: true }));
  } catch (err) {
    return { problems: [err.message] };
  }
  const input = {
    metadataFile: positionals[0],
    formFile: values.form,
    outDir: values.out ?? "generated",
    tokenClass: values.token ?? "umina",
    force: Boolean(values.force),
    dryRun: Boolean(values["dry-run"]),
    imagesOnly: Boolean(values["images-only"]),
  };
  const problems = [];
  if (positionals.length > 1) problems.push(`give one metadata file, got ${positionals.join(", ")}`);
  if (input.formFile && input.metadataFile) problems.push("give a metadata file or --form, not both");
  if (input.dryRun && input.imagesOnly) problems.push("give --dry-run or --images-only, not both");
  const tokenProblem = tokenClassProblem(input.tokenClass);
  if (tokenProblem) problems.push(tokenProblem);
  return { ...input, problems };
}
export const PINATA_PIN_JSON = "https://api.pinata.cloud/pinning/pinJSONToIPFS";
export const PINATA_PIN_FILE = "https://api.pinata.cloud/pinning/pinFileToIPFS";

/**
 * Checks the environment for minting a token class and returns the problems
 * found, each naming the variable that is wrong. An empty array means the
 * environment is usable. An Achala needs only its own token: its stones are
 * records in its metadata, not NFTs (umina-achala/umina-achala-web#144).
 */
export function validateMintEnv(env, tokenClass = "umina") {
  const names = ["OPERATOR_ID", TOKEN_CLASSES[tokenClass].envVar, "HCS_TOPIC_ID"];
  const problems = envProblems(env, [...names, "OPERATOR_KEY", "SUPPLY_KEY", "PINATA_JWT"]);

  const submitProblem = submitKeyProblem(env);
  if (submitProblem) problems.push(submitProblem);

  return problems;
}

/**
 * Returns the earlier MINT event for an item, by its umina_id or achala_id,
 * from a topic's events (see topicEvents in mirror.js), or undefined when it
 * was never minted (umina-achala/umina-achala-web#144).
 */
export function findMint(events, itemId) {
  return events.find(
    ({ event }) => event.event === "MINT" && (event.umina_id === itemId || event.achala_id === itemId),
  );
}

/**
 * Returns a problem message when the item's ID (umina_id or achala_id) does
 * not follow the scheme of the token class, so Achala metadata is never
 * minted as an Umiña or the other way round.
 * @param {object} properties the metadata's properties
 */
export function checkItemId(properties, tokenClass = "umina") {
  const { idField, idPattern, idExample } = MINT_CLASSES[tokenClass];
  const id = itemIdOf(properties);
  if (typeof properties?.[idField] === "string" && idPattern.test(id)) return null;
  const other = Object.keys(MINT_CLASSES).find((c) => MINT_CLASSES[c].idPattern.test(id ?? ""));
  const hint = other ? ` (an ${TOKEN_CLASSES[other].name} ID: give --token ${other})` : "";
  return `properties.${idField} must look like ${idExample}, got "${id}"${hint}`;
}

/** Pins a JSON document to IPFS through Pinata and returns its CID. */
export async function pinJson(json, name, jwt, fetchFn = fetch) {
  const response = await fetchFn(PINATA_PIN_JSON, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${jwt}`,
    },
    body: JSON.stringify({ pinataContent: json, pinataMetadata: { name } }),
  });
  if (!response.ok) {
    throw new Error(
      `Pinata pin failed: ${response.status} ${await response.text()}`,
    );
  }
  const { IpfsHash } = await response.json();
  return IpfsHash;
}

// Accepted photo extensions; the real type is checked with sharp later (#7)
const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];
const REFUSED_EXTENSIONS = {
  ".gif": "GIF has 256 colours; upload a JPEG, PNG or WebP photo",
  ".heic": "HEIC (an iPhone photo) is not supported; export or share it as JPEG",
  ".heif": "HEIC (an iPhone photo) is not supported; export or share it as JPEG",
};

const DOCUMENT_TYPES = {
  ".pdf": "application/pdf",
  ".glb": "model/gltf-binary",
};

/**
 * Reads the input-only `documents` list (receipts, permits, 3D scans). It is
 * optional and has the same entry shape as `images`.
 */
export function collectDocuments(metadata, baseDir) {
  const documents = [];
  const problems = [];
  const list = metadata.documents ?? [];
  if (!Array.isArray(list)) {
    return { documents, problems: ["documents must be a list"] };
  }
  list.forEach((entry, i) => {
    if (typeof entry?.file !== "string" || !entry.file) {
      problems.push(`documents[${i}].file is missing`);
      return;
    }
    const mime = DOCUMENT_TYPES[path.extname(entry.file).toLowerCase()];
    if (!mime) {
      problems.push(`documents[${i}].file "${entry.file}" is not a supported document type (pdf, glb)`);
      return;
    }
    documents.push({
      file: path.resolve(baseDir, entry.file),
      description: entry.description ?? "",
      mime,
    });
  });
  return { documents, problems };
}

/**
 * Reads the input-only photo fields from the metadata (umina-achala-chain#7):
 * `main_image` (required; its file becomes `image`, #42) and `images`
 * (optional, at most MAX_OTHER_IMAGES more; each goes in `files[]`). Each has a
 * `file` (relative to the metadata file) and an optional `description`.
 * Returns the photos in order, the main one first with index 1, with
 * absolute paths, plus any problems.
 */
export function collectImages(metadata, baseDir) {
  const images = [];
  const problems = [];
  const add = (entry, label, main) => {
    if (typeof entry?.file !== "string" || !entry.file) {
      problems.push(`${label}.file is missing`);
      return;
    }
    const ext = path.extname(entry.file).toLowerCase();
    if (REFUSED_EXTENSIONS[ext]) {
      problems.push(`${label}.file "${entry.file}": ${REFUSED_EXTENSIONS[ext]}`);
      return;
    }
    if (!IMAGE_EXTENSIONS.includes(ext)) {
      problems.push(`${label}.file "${entry.file}" is not a JPEG, PNG or WebP photo`);
      return;
    }
    const file = path.resolve(baseDir, entry.file);
    const earlier = images.find((img) => img.file === file);
    if (earlier) {
      problems.push(`${label}.file "${entry.file}" is already ${earlier.label}; list each photo once`);
      return;
    }
    images.push({
      file,
      description: entry.description ?? "",
      label,
      main,
      index: images.length + 1,
    });
  };
  if (!metadata.main_image) {
    problems.push("main_image is required: the photo that becomes `image`");
  } else {
    add(metadata.main_image, "main_image", true);
  }
  const others = metadata.images ?? [];
  if (!Array.isArray(others)) {
    problems.push("images must be a list");
  } else if (others.length > MAX_OTHER_IMAGES) {
    problems.push(`images lists ${others.length} photos; at most ${MAX_OTHER_IMAGES} besides main_image`);
  } else {
    others.forEach((entry, i) => add(entry, `images[${i}]`, false));
  }
  return { images, problems };
}

/** Returns the images whose file does not exist. */
export function missingAssets(images) {
  return images.filter((a) => !fs.existsSync(a.file));
}

/**
 * Returns a problem message when some file lives under the testnet folder
 * but the folder itself does not exist (it is a git-ignored symlink to the
 * umina-achala-testnet repo, so a fresh clone does not have it).
 */
export function testnetFolderProblem(images, testnetDir) {
  const inTestnet = images.some((a) => a.file.startsWith(testnetDir + path.sep));
  return inTestnet && !fs.existsSync(testnetDir)
    ? `${testnetDir} is missing. It is git-ignored; link it to the umina-achala-testnet repo: ln -s ../umina-achala-testnet testnet`
    : null;
}

/**
 * Builds one record that gets pinned, the item or a stone of an Achala:
 * drops the input-only `main_image`, `images` and `documents`; sets `image`
 * and `type` from the main photo's file, which is not repeated in `files[]`
 * (#42); adds one `files[]` entry per other photo (with its SHA-256
 * `checksum` once written) and then one per document; links each
 * certificate to its pinned report (#38).
 */
function buildRecord(record, images, documents, uri) {
  const { main_image: _main, images: _images, documents: _documents, ...rest } = record;
  const photo = (img) => ({
    uri: uri(img.version),
    type: img.version.mime,
    ...(img.version.checksum && { checksum: img.version.checksum }),
    metadata: { description: img.description },
  });
  const document = (doc) => ({ uri: uri(doc), type: doc.mime, metadata: { description: doc.description } });
  const built = {
    ...rest,
    files: [...(rest.files ?? []), ...images.filter((img) => !img.main).map(photo), ...documents.map(document)],
  };
  // A certificate's report is one of the documents: link it by its URI (#38)
  if (Array.isArray(built.properties?.certifications)) {
    built.properties = { ...built.properties, certifications: built.properties.certifications.map(linked(uri)) };
  }
  const main = images.find((img) => img.main);
  if (main) {
    built.image = uri(main.version);
    built.type = main.version.mime;
  }
  return ordered(built);
}

/** The key order of pinned metadata, as in the json/ examples; other keys follow. */
const KEY_ORDER = ["name", "creator", "description", "image", "type", "format", "metadata_version", "properties", "files", "attributes"];
const ordered = (record) => {
  const keys = [...KEY_ORDER.filter((k) => k in record), ...Object.keys(record).filter((k) => !KEY_ORDER.includes(k))];
  return Object.fromEntries(keys.map((k) => [k, record[k]]));
};

/** A certificate's or mounting material's document, as its pinned URI. */
const linked = (uri) => (entry) =>
  typeof entry?.document === "string" && !entry.document.startsWith("ipfs://")
    ? { ...entry, document: uri({ file: entry.document }) }
    : entry;

/**
 * Builds the HIP-412 metadata that gets pinned (umina-achala-chain#7): the
 * item as buildRecord makes it and, for an Achala, each stone of uminas the
 * same way from its own photos and documents (umina-achala/umina-achala-web#144),
 * and each mounting material's document as its pinned URI. Files with no
 * CID yet get a placeholder ipfs:// URI, so the schema can be checked before
 * anything is pinned.
 * @param {object} metadata
 * @param {Array<{ main: boolean, description: string, version: object }>} images
 *   from collectImages, with `version` from planVersion or writeVersion
 * @param {Array<{ images: object[], documents: object[] }>} [stones] each
 *   stone's photos and documents, in the order of properties.uminas
 */
export function buildMetadata(metadata, images, cidsByFile = new Map(), documents = [], stones = []) {
  const uri = (item) => `ipfs://${cidsByFile.get(item.file) ?? "pending"}`;
  const built = buildRecord(structuredClone(metadata), images, documents, uri);
  const properties = built.properties ?? {};
  if (Array.isArray(properties.uminas)) {
    properties.uminas = properties.uminas.map((stone, i) =>
      buildRecord(stone, stones[i]?.images ?? [], stones[i]?.documents ?? [], uri),
    );
  }
  if (Array.isArray(properties.mounting_materials)) {
    properties.mounting_materials = properties.mounting_materials.map(linked(uri));
  }
  return built;
}

/**
 * One item or stone record with placeholder assets: drops the input-only
 * `main_image`, `images` and `documents`, and fills `image` and `files` when
 * they are absent. Each document of a supported type becomes a placeholder
 * file of that type, as buildMetadata makes it.
 */
function placeholderAssets(record) {
  const { main_image: _main, images: _images, documents, ...rest } = record;
  const documentFiles = (Array.isArray(documents) ? documents : []).flatMap((doc) => {
    const type = DOCUMENT_TYPES[path.extname(String(doc?.file ?? "")).toLowerCase()];
    return type ? [{ uri: "ipfs://pending", type, metadata: { description: doc.description ?? "" } }] : [];
  });
  return { ...rest, image: rest.image ?? "ipfs://pending", files: rest.files ?? documentFiles };
}

/**
 * For checking a metadata file before anything is pinned: the item, and
 * each stone of an Achala's uminas, with placeholder assets (see
 * placeholderAssets), so checks that need a document see it. The names are
 * the ones the mint builds (#38): the item's, and each stone's in an Achala.
 */
export function withPlaceholderAssets(metadata) {
  const filled = placeholderAssets(structuredClone(metadata));
  if (Array.isArray(filled.properties?.uminas)) {
    filled.properties.uminas = filled.properties.uminas.map((stone) => {
      const record = placeholderAssets(stone ?? {});
      return { ...record, name: stoneName(record.properties), attributes: record.attributes ?? [] };
    });
  }
  return { ...filled, name: builtName(filled) };
}

/** Pins a file to IPFS through Pinata and returns its CID. */
export async function pinFile(file, name, mime, jwt, fetchFn = fetch) {
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(file)], { type: mime }), path.basename(file));
  form.append("pinataMetadata", JSON.stringify({ name }));
  const response = await fetchFn(PINATA_PIN_FILE, {
    method: "POST",
    headers: { authorization: `Bearer ${jwt}` },
    body: form,
  });
  if (!response.ok) {
    throw new Error(
      `Pinata file pin failed for ${name}: ${response.status} ${await response.text()}`,
    );
  }
  const { IpfsHash } = await response.json();
  return IpfsHash;
}
