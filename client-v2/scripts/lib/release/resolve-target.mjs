// Loaded alone: the server workflows run it with bare `node`, before any install, so it imports nothing but node's own modules
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** gcloud's own test for all traffic: `_ALL_TRAFFIC_EPSILON = 1e-4` in api_lib/app/version_util.py. Its smallest real split is 0.001, so a live 0.999 is a split */
const ALL_TRAFFIC = 1 - 1e-4;
const VERSION_FORMAT = /^[a-z0-9][a-z0-9.-]*$/;

/** Refuses a list it cannot fully read: a wrong guess here moves production traffic */
function getVersions(versions) {
  if (!Array.isArray(versions)) {
    throw new Error("Unreadable version list: not an array");
  }
  if (versions.length === 0) throw new Error("No versions in the list");
  return versions.map((record) => {
    const id = record?.id;
    const split = record?.traffic_split;
    const status = record?.version?.servingStatus;
    const createdAt = Date.parse(record?.version?.createTime);
    if (
      typeof id !== "string" ||
      typeof split !== "number" ||
      typeof status !== "string" ||
      Number.isNaN(createdAt)
    ) {
      throw new Error(
        `Unreadable version list: ${JSON.stringify(
          record
        )} lacks id, traffic_split, version.servingStatus or version.createTime`
      );
    }
    return { id, split, status, createdAt };
  });
}

/** The label a tag deploys under: cicd.yml replaces its periods with dashes */
function getLabel(requested) {
  if (!VERSION_FORMAT.test(requested)) {
    throw new Error(`Malformed version ${JSON.stringify(requested)}`);
  }
  return requested.replaceAll(".", "-");
}

function findVersion(label, list) {
  const named = list.find(({ id }) => id === label);
  if (!named) {
    const known = list.map(({ id }) => id).join(", ");
    throw new Error(`Unknown version "${label}"; existing: ${known}`);
  }
  return named;
}

/** The versions an empty-input rollback can choose from, the one it takes first */
function getRollbackTargets(live, list) {
  return list
    .filter(
      ({ status, createdAt }) =>
        status === "SERVING" && createdAt < live.createdAt
    )
    .sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Picks the version to send all traffic to: the requested one, or with none requested, the newest serving version created before
 * the live one. `current` is undefined when no single version holds all traffic. The list does not say which versions were ever live, so a
 * parked version that never was counts as the one before.
 * @param {string} requested a version label or git tag, or empty to roll back
 * @param {unknown[]} versions `gcloud app versions list --format=json`
 * @returns {{ current: string | undefined, target: string, isChanged: boolean }}
 * @throws {Error} on a malformed request, an unreadable list, or no usable target; the message says why
 */
export function selectTarget(requested, versions) {
  const label = requested && getLabel(requested);
  const list = getVersions(versions);
  const live = list.find(({ split }) => split >= ALL_TRAFFIC);
  const current = live?.id;

  if (label) {
    const named = findVersion(label, list);
    if (named.status !== "SERVING") {
      throw new Error(`Version "${label}" is ${named.status}, not SERVING`);
    }
    return { current, target: label, isChanged: label !== current };
  }

  if (!live) {
    throw new Error("Traffic is split between versions; name a version");
  }
  const [previous] = getRollbackTargets(live, list);
  if (!previous) {
    throw new Error(
      `Nothing to roll back to: no serving version before "${live.id}"`
    );
  }
  return { current, target: previous.id, isChanged: true };
}

/**
 * @param {string} target the version label that should now be live
 * @param {unknown[]} versions `gcloud app versions list --format=json`
 * @throws {Error} unless `target` holds all traffic
 */
export function assertLive(target, versions) {
  const live = getVersions(versions).find(({ id }) => id === target);
  if (!live || live.split < ALL_TRAFFIC) {
    throw new Error(`Version "${target}" does not hold all traffic`);
  }
}

/**
 * @param {unknown[]} versions `gcloud app versions list --format=json`
 * @returns {string} one summary line per version receiving traffic, with its share
 * @throws {Error} on an unreadable list
 */
export function describeTraffic(versions) {
  return getVersions(versions)
    .filter(({ split }) => split > 0)
    .map(({ id, split }) => `- \`${id}\`: ${split}`)
    .join("\n");
}

/**
 * Picks the version to delete. Refuses one with any traffic, and refuses every version while the list shows no traffic at all: a
 * service always has a live version, so such a list does not say which one it is. Refuses the last version an empty-input rollback can
 * choose, but not one of several: the newest of them may be the broken one that has to go. Split traffic has no such rollback to keep.
 * @param {string} requested a version label or git tag
 * @param {unknown[]} versions `gcloud app versions list --format=json`
 * @returns {string} the label of the version to delete
 * @throws {Error} on a malformed request, an unreadable list, or a version that must stay; the message says why
 */
export function selectDeletion(requested, versions) {
  const label = getLabel(requested);
  const list = getVersions(versions);
  const named = findVersion(label, list);
  if (named.split !== 0) {
    throw new Error(
      `Version "${label}" receives traffic (${named.split}); nothing deleted`
    );
  }
  if (!list.some(({ split }) => split > 0)) {
    throw new Error(
      "No version in the list receives traffic, so the live one is unknown; nothing deleted"
    );
  }
  const live = list.find(({ split }) => split >= ALL_TRAFFIC);
  const targets = live ? getRollbackTargets(live, list) : [];
  if (targets.length === 1 && targets[0].id === label) {
    throw new Error(
      `Version "${label}" is the only one to roll back to from "${live.id}"; nothing deleted`
    );
  }
  return label;
}

/**
 * @param {string} label the version that should no longer exist
 * @param {unknown[]} versions `gcloud app versions list --format=json`
 * @throws {Error} while `label` is still in the list
 */
export function assertDeleted(label, versions) {
  if (!label) throw new Error("No version to check");
  if (getVersions(versions).some(({ id }) => id === label)) {
    throw new Error(`Version "${label}" still exists`);
  }
}

/**
 * Unlike the functions that choose a version, takes a record with missing fields and shows `?` for each: a half-made version is what a
 * reader of the list after a failed deploy looks for.
 * @param {unknown[]} versions `gcloud app versions list --format=json`
 * @returns {string} a Markdown table of every version, newest first
 * @throws {Error} when the list is not an array
 */
export function describeVersions(versions) {
  if (!Array.isArray(versions)) {
    throw new Error("Unreadable version list: not an array");
  }
  if (versions.length === 0) return "No versions.";
  const rows = versions
    .map((record) => ({
      id: record?.id ?? "?",
      split: record?.traffic_split ?? "?",
      status: record?.version?.servingStatus ?? "?",
      createTime: record?.version?.createTime ?? "?",
    }))
    .sort(
      (a, b) =>
        (Date.parse(b.createTime) || 0) - (Date.parse(a.createTime) || 0)
    )
    .map(
      ({ id, split, status, createTime }) =>
        `| \`${id}\` | ${split} | ${status} | ${createTime} |`
    );
  return [
    "| Version | Traffic | Status | Created |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function main(mode) {
  let versions;
  try {
    versions = JSON.parse(readFileSync(0, "utf8"));
  } catch (error) {
    throw new Error(`Unreadable version list: ${error.message}`, {
      cause: error,
    });
  }
  if (mode === "verify") {
    assertLive(process.env.TARGET_VERSION ?? "", versions);
    return;
  }
  if (mode === "traffic") {
    console.log(describeTraffic(versions));
    return;
  }
  if (mode === "list") {
    console.log(describeVersions(versions));
    return;
  }
  if (mode === "delete") {
    const target = selectDeletion(
      process.env.REQUESTED_VERSION ?? "",
      versions
    );
    console.log(`target=${target}`);
    return;
  }
  if (mode === "deleted") {
    assertDeleted(process.env.TARGET_VERSION ?? "", versions);
    return;
  }
  if (mode !== "select") throw new Error(`Unknown mode ${mode}`);
  const { current, target, isChanged } = selectTarget(
    process.env.REQUESTED_VERSION ?? "",
    versions
  );
  console.log(
    `current=${current ?? "split"}\ntarget=${target}\nchanged=${isChanged}`
  );
}

// Realpath: if this ever read false on a CI path, `verify` would exit 0 having checked nothing
if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
