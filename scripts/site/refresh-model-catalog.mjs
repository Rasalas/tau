#!/usr/bin/env node
// Run before the existing Pages signing step. Only data crosses from npm.
// No package install, extraction to disk, import or lifecycle scripts.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { RELEASE_PUBLIC_KEYS } from "../../bin/tau-update-helper.mjs";
import { verifyFeed } from "../packaging/release-signing.mjs";
import { canonicalCatalog, SOURCE, TARGET } from "./build-model-catalog.mjs";

import { additions, readProviderData, verifyPackage, BASELINE, PACKAGE_PAGE, PROVIDERS, REGISTRY } from "../../src/main/pi-release-data.ts";
export { additions, verifyPackage };

const PUBLISHED = "https://rasalas.github.io/tau/catalog/models.json";
// Old clients must keep receiving additions even when the working tree upgrades Pi.
const BASE_HASH = "sha512-1T7LAkc/5Bvc0v6w4vAGVdCrli0o/E0pEmYKTnixu95vSFArBjvbhS/G4ZwI0RUePgf0Imcu0VyqlM4EcXxqfw==";
const integer = (n) => Number.isInteger(n) && n > 0 && n <= 100_000_000;

async function download(url, limit) {
  const response = await fetch(url, { signal: AbortSignal.timeout(25_000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Cannot read " + url + " (HTTP " + response.status + ")");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error("Download too large for " + url);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function archive(version, integrity) {
  const bytes = await download(REGISTRY + "/-/pi-ai-" + version + ".tgz", 8_000_000);
  if ("sha512-" + createHash("sha512").update(bytes).digest("base64") !== integrity) throw new Error("Pi package integrity mismatch");
  return bytes;
}

function readModels(bytes, provider) {
  const raw = execFileSync("tar", ["-xzOf", "-", "package/dist/providers/data/" + provider + ".json"], {
    input: bytes, maxBuffer: 8_000_000, timeout: 5000,
  });
  return readProviderData(raw.toString("utf8"), provider);
}

/** Curated exceptions win. An unchanged payload keeps its exact revision and bytes. */
export function nextCatalog(seed, published, fresh) {
  const lookup = (model) => model.provider + "/" + model.id;
  const previous = new Map(published.models.map((model) => [lookup(model), model]));
  const merged = new Map(fresh.map((model) => {
    const prior = previous.get(lookup(model));
    const same = prior && JSON.stringify({ ...prior, source: "" }) === JSON.stringify({ ...model, source: "" });
    return [lookup(model), same ? prior : model];
  }));
  for (const model of seed.models) merged.set(lookup(model), model);
  const models = [...merged.values()];
  const serialize = (revision) => canonicalCatalog(JSON.stringify({ schema: 1, revision, models }));
  if (serialize(published.revision) === canonicalCatalog(JSON.stringify(published)) && seed.revision <= published.revision) return undefined;
  const revision = Math.max(seed.revision, published.revision + 1);
  const text = serialize(revision);
  if (!integer(revision) || models.length > 2000 || Buffer.byteLength(text) > 1_000_000) throw new Error("Model catalog exceeds host limits");
  return text;
}

export async function refreshCatalog(target = TARGET) {
  const seed = JSON.parse(readFileSync(SOURCE, "utf8"));
  const [previous, signature, raw] = await Promise.all([
    download(PUBLISHED, 1_000_000), download(PUBLISHED + ".sig", 8192), download(REGISTRY + "/latest", 1_000_000),
  ]);
  if (!verifyFeed(previous, signature.toString(), RELEASE_PUBLIC_KEYS)) throw new Error("Untrusted published model catalog");
  const published = JSON.parse(previous);
  const metadata = JSON.parse(raw);
  verifyPackage(metadata);
  // A stale registry mirror must never turn an earlier release into a new revision.
  const newer = (version) => metadata.version.localeCompare(version, "en", { numeric: true }) < 0;
  if (published.models.some((model) => model.source?.startsWith(PACKAGE_PAGE) && newer(model.source.slice(PACKAGE_PAGE.length)))) {
    throw new Error("Pi release is older than the published catalog");
  }
  const [base, latest] = await Promise.all([archive(BASELINE, BASE_HASH), archive(metadata.version, metadata.dist.integrity)]);
  const files = new Set(execFileSync("tar", ["-tzf", "-"], { input: latest, encoding: "utf8", timeout: 5000 }).split("\n"));
  const providers = PROVIDERS.filter((id) => files.has("package/dist/providers/data/" + id + ".json"));
  if (!providers.length) throw new Error("Missing Pi provider data");
  const fresh = providers.flatMap((id) => additions(id, readModels(base, id), readModels(latest, id), metadata.version));
  const changed = nextCatalog(seed, published, fresh);
  const text = changed ?? previous.toString();
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  return { version: metadata.version, count: JSON.parse(text).models.length, changed: changed !== undefined };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await refreshCatalog(process.argv[2]);
  console.log("Pi", result.version, "·", result.count, "models ·", result.changed ? "updated" : "unchanged");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "changed=" + result.changed + "\n");
}
