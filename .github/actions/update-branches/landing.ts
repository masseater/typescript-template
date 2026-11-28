import { setTimeout as sleep } from "node:timers/promises";

import { field } from "../shared/runner.ts";
import { defaultBranch, gh, ghText, repository } from "./context.ts";
import { orphaned, sharedVersions } from "./queue.ts";
import type { ChangedFile, PullRequest } from "./queue.ts";

const MERGE_ATTEMPTS = 4;
const RETRY_DELAY_MS = 5000;
const NONE = 0;
const ONE = 1;
const COMPARE_FILE_LIMIT = 300;
const MANIFEST_CHANGES = String.raw`{count: (.files // [] | length), manifests: [.files[]? | select(.filename | test("(^|/)package\\.json$")) | {filename, patch: (.patch // "")}]}`;

const label = (pull: PullRequest): string => `#${String(pull.number)}`;

const marker = (pull: PullRequest, kind: string): string =>
  `<!-- update-branches:${kind}:${pull.head} -->`;

const kindOf = (pull: PullRequest): string => {
  if (pull.state === "DIRTY") {
    return "DIRTY";
  }
  return "FAILED";
};

export const report = (pull: PullRequest, reason: string): void => {
  const mark = marker(pull, kindOf(pull));
  try {
    const bodies = gh([
      "api",
      "--paginate",
      `repos/${repository}/issues/${String(pull.number)}/comments`,
      "--jq",
      ".[].body",
    ]);
    if (bodies.some((body) => body.includes(mark))) {
      return;
    }
    gh([
      "pr",
      "comment",
      String(pull.number),
      "--repo",
      repository,
      "--body",
      `${mark}\nThe merge queue skips this pull request because ${reason}. Every pull request that is not a draft joins the queue by itself, so nothing needs turning on: fix it on this branch and push, and the queue merges it on its own. Make it a draft to keep it out of the queue.`,
    ]);
    console.log(`::warning::${label(pull)} is skipped: ${reason}`);
  } catch {
    console.log(`::warning::Could not report on pull request ${label(pull)}`);
  }
};

const wasMerged = (branch: string): boolean => {
  const [found] = gh([
    "pr",
    "list",
    "--repo",
    repository,
    "--state",
    "merged",
    "--head",
    branch,
    "--json",
    "number",
    "--jq",
    ".[0].number",
  ]);
  return found !== undefined && found !== "null";
};

export const retarget = (open: readonly PullRequest[]): number =>
  orphaned(open, defaultBranch).filter((pull) => {
    if (!wasMerged(pull.base)) {
      return false;
    }
    gh(["pr", "edit", String(pull.number), "--repo", repository, "--base", defaultBranch]);
    console.log(`Retargeted ${label(pull)} from merged \`${pull.base}\` to \`${defaultBranch}\``);
    return true;
  }).length;

const changedFile = (entry: unknown): ChangedFile => ({
  filename: String(field(entry, "filename")),
  patch: String(field(entry, "patch")),
});

const manifestsOf = (value: unknown): readonly ChangedFile[] => {
  const found = field(value, "manifests");
  if (Array.isArray(found)) {
    return found.map((entry) => changedFile(entry));
  }
  return [];
};

const defaultChanges = (pull: PullRequest): unknown =>
  JSON.parse(
    ghText([
      "api",
      `repos/${repository}/compare/${pull.head}...${defaultBranch}?per_page=1`,
      "--jq",
      MANIFEST_CHANGES,
    ]),
  );

const pullFiles = (pull: PullRequest): readonly string[] =>
  gh([
    "api",
    "--paginate",
    `repos/${repository}/pulls/${String(pull.number)}/files`,
    "--jq",
    ".[].filename",
  ]);

const sharedReason = (shared: readonly string[]): string | undefined => {
  if (shared.length === NONE) {
    return undefined;
  }
  const places = shared.map((directory) => `\`/${directory}\``).join(", ");
  return `\`${defaultBranch}\` changed the version of ${places}, which this pull request also changes`;
};

const staleness = (pull: PullRequest): string | undefined => {
  const changes = defaultChanges(pull);
  if (Number(field(changes, "count")) >= COMPARE_FILE_LIMIT) {
    return `\`${defaultBranch}\` changed ${String(COMPARE_FILE_LIMIT)} files or more since this branch left it`;
  }
  const manifests = manifestsOf(changes);
  if (manifests.length === NONE) {
    return undefined;
  }
  return sharedReason(sharedVersions(manifests, pullFiles(pull)));
};

const readStaleness = (pull: PullRequest): string | undefined => {
  try {
    return staleness(pull);
  } catch {
    console.log(
      `::warning::Could not compare ${label(pull)} with ${defaultBranch}; merging on its checks`,
    );
    return undefined;
  }
};

const fresh = (pull: PullRequest): boolean => {
  const reason = readStaleness(pull);
  if (reason === undefined) {
    return true;
  }
  try {
    gh([
      "api",
      "--method",
      "PUT",
      `repos/${repository}/pulls/${String(pull.number)}/update-branch`,
      "-f",
      `expected_head_sha=${pull.head}`,
    ]);
    console.log(
      `Updated ${label(pull)} with ${defaultBranch} and left it for its checks: ${reason}`,
    );
  } catch {
    console.log(`::warning::Could not update ${label(pull)} with ${defaultBranch}: ${reason}`);
  }
  return false;
};

const mergeOnce = (pull: PullRequest): boolean => {
  try {
    gh([
      "pr",
      "merge",
      String(pull.number),
      "--repo",
      repository,
      "--squash",
      "--match-head-commit",
      pull.head,
    ]);
    return true;
  } catch {
    return false;
  }
};

const conflicting = (pull: PullRequest): boolean => {
  const [state] = gh([
    "pr",
    "view",
    String(pull.number),
    "--repo",
    repository,
    "--json",
    "mergeStateStatus",
    "--jq",
    ".mergeStateStatus",
  ]);
  return state === "DIRTY";
};

const merge = async (pull: PullRequest, attempt = ONE): Promise<boolean> => {
  if (mergeOnce(pull)) {
    console.log(`Merged ${label(pull)}`);
    return true;
  }
  if (attempt >= MERGE_ATTEMPTS || conflicting(pull)) {
    console.log(`::warning::Could not merge ${label(pull)}`);
    return false;
  }
  await sleep(RETRY_DELAY_MS);
  return merge(pull, attempt + ONE);
};

export const mergeAll = async (ready: readonly PullRequest[]): Promise<number> => {
  const [next, ...rest] = ready;
  if (next === undefined) {
    return NONE;
  }
  const landed = fresh(next) && (await merge(next));
  const others = await mergeAll(rest);
  return others + Number(landed);
};
