/**
 * @file mint/prepare.js
 * @description Step 1 of mintNFT.js (umina-achala-chain#34): read the input,
 * check the environment and the metadata, and plan the image files. It
 * sends nothing; the only file it writes is the metadata generated from a
 * form post (--form).
 */

import fs from "fs";
import path from "path";
import { validateMetadata } from "./metadataValidator.js";
import { inspectImage, planVersion } from "./images.js";
import {
  buildMetadata,
  checkItemId,
  collectDocuments,
  collectImages,
  MINT_CLASSES,
  missingAssets,
  testnetFolderProblem,
  validateMintEnv,
} from "./lib.js";
import { metadataFromForm, writeGeneratedMetadata } from "./formPost.js";
import { documentProblems as certificationDocumentProblems } from "./certifications.js";
import { typedNameProblem } from "./names.js";
import { itemIdOf } from "../token/lib.js";

/**
 * Prepares a mint. Returns the problems found (empty when the mint can go
 * on) and what the next steps need: the metadata, its photos with their
 * planned files in <outDir>/<item ID>/, its documents, for an Achala each
 * stone's photos (in <outDir>/<achala_id>/<umina_id>/) and documents
 * (stones), and the generated metadata file when the input was a form post.
 * @param {{ metadataFile?: string, formFile?: string, outDir: string, tokenClass: string, imagesOnly: boolean }} input
 * @param {object} steps the class's mint steps (umina.js or achala.js)
 * @param {Record<string, string | undefined>} env
 */
export async function prepareMint(input, steps, env) {
  const { formFile, outDir, tokenClass, imagesOnly } = input;
  let { metadataFile } = input;
  let generatedFile;

  // --images-only never leaves the machine, so it needs no credentials
  const problems = imagesOnly ? [] : validateMintEnv(env, tokenClass);
  if (formFile) {
    // Simulated form post: generate the metadata file from it first
    const form = JSON.parse(fs.readFileSync(formFile, "utf8"));
    const named = typedNameProblem(form, formFile);
    if (named) problems.push(named);
    (Array.isArray(form.uminas) ? form.uminas : []).forEach((stone, i) => {
      const stoneNamed = typedNameProblem(stone, `${formFile} uminas[${i}]`);
      if (stoneNamed) problems.push(stoneNamed);
    });
    const template = JSON.parse(fs.readFileSync(MINT_CLASSES[tokenClass].template, "utf8"));
    const generated = metadataFromForm(form, template, path.dirname(path.resolve(formFile)));
    metadataFile = generatedFile = writeGeneratedMetadata(steps.fill(generated, env), outDir);
  }
  const read = JSON.parse(fs.readFileSync(metadataFile, "utf8"));
  if (!formFile) {
    const named = typedNameProblem(read, metadataFile);
    if (named) problems.push(named);
  }
  const metadata = steps.fill(read, env);
  problems.push(...steps.inputProblems(metadata, env, { imagesOnly }));

  const baseDir = path.dirname(path.resolve(metadataFile));
  const { images, problems: imageProblems } = collectImages(metadata, baseDir);
  problems.push(...imageProblems);
  const { documents, problems: documentProblems } = collectDocuments(metadata, baseDir);
  problems.push(...documentProblems);
  // Each certificate's report must be one of the documents; its path is
  // resolved so buildMetadata can swap in the pinned URI (#38)
  const certified = certificationDocumentProblems(metadata.properties, documents, baseDir);
  problems.push(...certified.problems);
  if (certified.certifications) metadata.properties.certifications = certified.certifications;
  // An Achala's stones: each its own photos, documents and certificates (#144)
  const stones = stonesOf(metadata).map((stone, i) => {
    const where = `properties.uminas[${i}]`;
    const collected = collectImages(stone, baseDir);
    collected.images.forEach((img) => (img.label = `${where}.${img.label}`));
    problems.push(...collected.problems.map((p) => `${where}: ${p}`));
    const docs = collectDocuments(stone, baseDir);
    problems.push(...docs.problems.map((p) => `${where}: ${p}`));
    const certs = certificationDocumentProblems(stone.properties, docs.documents, baseDir);
    problems.push(...certs.problems.map((p) => `${where}: ${p}`));
    if (certs.certifications) stone.properties.certifications = certs.certifications;
    return { images: collected.images, documents: docs.documents };
  });
  problems.push(...mountingDocumentProblems(metadata.properties, documents, baseDir));
  // Resolved like a certificate's report, so buildMetadata can swap in the pinned URI
  if (Array.isArray(metadata.properties?.mounting_materials)) {
    metadata.properties.mounting_materials = metadata.properties.mounting_materials.map((m) =>
      typeof m?.document === "string" && m.document && !m.document.startsWith("ipfs://")
        ? { ...m, document: path.resolve(baseDir, m.document) }
        : m,
    );
  }
  const uploads = [...images, ...documents, ...stones.flatMap((s) => [...s.images, ...s.documents])];
  const testnetProblem = testnetFolderProblem(uploads, path.resolve("testnet"));
  if (testnetProblem) problems.push(testnetProblem);
  else missingAssets(uploads).forEach((a) => problems.push(`file not found: ${a.file}`));
  const idProblem = checkItemId(metadata.properties, tokenClass);
  if (idProblem) problems.push(idProblem);

  // Check each photo from its header (type, size, pixels, transparency) and
  // plan its file in <outDir>/<stone_id>/ (#7, #42); nothing is written yet
  if (!problems.length) {
    const itemDir = path.join(outDir, itemIdOf(metadata.properties));
    const planned = [
      ...images.map((image) => [image, itemDir]),
      // a stone's photos in generated/<achala_id>/<umina_id>/
      ...stones.flatMap((stone, i) =>
        stone.images.map((image) => [image, path.join(itemDir, String(stonesOf(metadata)[i].properties?.umina_id))]),
      ),
    ];
    for (const [image, dir] of planned) {
      const info = await inspectImage(image.file, image.label);
      if (info.problem) problems.push(info.problem);
      else Object.assign(image, { info, version: planVersion(image, info, dir) });
    }
  }
  if (!problems.length) {
    // The files have no CIDs yet, so check the schema with placeholder URIs;
    // the name is built as the mint builds it (#38)
    const built = buildMetadata(steps.withName(metadata), images, undefined, documents, stones);
    const { valid, errors } = validateMetadata(built, tokenClass);
    if (!valid) {
      errors.forEach((e) =>
        problems.push(`${metadataFile} failed validation: ${e.instancePath || "/"} ${e.message}`),
      );
    }
  }
  return { problems, metadata, metadataFile, generatedFile, images, documents, stones };
}

/** An Achala's stones (properties.uminas), or none for an Umiña. */
function stonesOf(metadata) {
  return Array.isArray(metadata.properties?.uminas) ? metadata.properties.uminas : [];
}

/** Each mounting material's document must be one of the post's documents (#144). */
function mountingDocumentProblems(properties, documents, baseDir) {
  const files = new Set(documents.map((d) => d.file));
  return (Array.isArray(properties?.mounting_materials) ? properties.mounting_materials : []).flatMap((m, i) =>
    typeof m?.document === "string" && m.document && !m.document.startsWith("ipfs://") && !files.has(path.resolve(baseDir, m.document))
      ? [`properties.mounting_materials[${i}].document "${m.document}" is not in documents: add the invoice to the post's documents`]
      : [],
  );
}
