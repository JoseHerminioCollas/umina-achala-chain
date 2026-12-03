/**
 * @file formPost.js
 * @description Turns a mint form post into the metadata JSON file that
 * mintNFT.js reads. The post is simulated by a JSON file: the form's text
 * fields, plus the uploaded `main_image`, `images` and `documents`, each with a `file` (a
 * path relative to the post) and a `description`.
 *
 * The metadata starts as a copy of json/umina-template.json (fixed fields keep their
 * values, everything the form supplies is null) and is filled from the post.
 * `creator` defaults to the template's (Umiña Achala); the form sets it to the
 * seller or the artisan for a merchant's item (umina-achala-chain#31).
 * Fields the post leaves empty are removed, so "absent" means "not provided"
 * and a missing compliance field fails validation instead of passing as "".
 */

import fs from "fs";
import path from "path";
import { itemIdOf } from "../token/lib.js";

const RESERVED = ["name", "description", "creator", "attributes", "main_image", "images", "documents"];

/** Converts the form's `attributes` map into pairs, skipping empty values. */
function toAttributes(attributes = {}) {
  return Object.entries(attributes)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([trait_type, value]) => ({ trait_type, value }));
}

/** Makes upload paths absolute, so the metadata file can live anywhere. */
function resolveUploads(list = [], baseDir) {
  return list.map((entry) => ({
    ...entry,
    file: typeof entry?.file === "string" ? path.resolve(baseDir, entry.file) : entry?.file,
  }));
}

const isEmpty = (value) => value === null || value === undefined || value === "";

/** Removes null and "" values, and objects left empty, at every depth. */
function prune(object) {
  const result = {};
  for (const [key, value] of Object.entries(object)) {
    const kept =
      value && typeof value === "object" && !Array.isArray(value) ? prune(value) : value;
    const emptyObject =
      kept && typeof kept === "object" && !Array.isArray(kept) && !Object.keys(kept).length;
    if (!isEmpty(kept) && !emptyObject) result[key] = kept;
  }
  return result;
}

/**
 * Fills a copy of the template from a form post. Every field other than name,
 * description, creator, attributes, images and documents goes under `properties`.
 * Empty fields are removed. The post's name is not copied: the mint builds it,
 * and prepareMint refuses a post that has one (umina-achala-chain#38).
 */
export function metadataFromForm(form, template, baseDir) {
  const filled = structuredClone(template);
  filled.description = form.description;
  if (form.creator) filled.creator = form.creator;
  filled.properties = prune({
    ...filled.properties,
    ...Object.fromEntries(Object.entries(form).filter(([key]) => !RESERVED.includes(key))),
  });
  // A certificate's report names a file of the post, like the uploads (#38)
  if (Array.isArray(filled.properties.certifications)) {
    filled.properties.certifications = filled.properties.certifications.map((c) =>
      typeof c?.document === "string" && c.document ? { ...c, document: path.resolve(baseDir, c.document) } : c,
    );
  }
  filled.attributes = toAttributes(form.attributes);
  if (form.main_image) filled.main_image = resolveUploads([form.main_image], baseDir)[0];
  filled.images = resolveUploads(form.images, baseDir);
  filled.documents = resolveUploads(form.documents, baseDir);
  return prune(filled);
}

/** Writes the generated metadata to <outDir>/<umina_id or achala_id>.json and returns the path. */
export function writeGeneratedMetadata(metadata, outDir) {
  const id = itemIdOf(metadata.properties);
  if (typeof id !== "string" || !/^[\w.-]+$/.test(id)) {
    throw new Error(`cannot name the metadata file: the umina_id or achala_id is "${id}"`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${id}.json`);
  fs.writeFileSync(file, JSON.stringify(metadata, null, 2) + "\n");
  return file;
}
