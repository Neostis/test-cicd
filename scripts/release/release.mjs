// Release helper used by .github/workflows/release.yml and pr-title.yml.
// Commit and versioning rules: Conventional Commits, English ASCII only, git tags vX.Y.Z.
//
//   node scripts/release/release.mjs lint-title            (reads PR_TITLE)
//   node scripts/release/release.mjs plan --env sit|uat|main [--repo owner/name] [--out dir]
//   node scripts/release/release.mjs promote-notes --env uat|main < notes.md
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const TYPES = [
  "feat",
  "fix",
  "perf",
  "refactor",
  "remove",
  "revert",
  "security",
  "build",
  "chore",
  "docs",
  "test",
  "ci",
];
export const ENV_LABEL = { sit: "SIT", uat: "UAT", main: "Production" };
const SECTIONS = [
  "Breaking Changes",
  "Added",
  "Changed",
  "Fixed",
  "Removed",
  "Security",
  "Dependencies",
  "Other Changes",
];
const HEADER =
  /^(?<type>[a-z]+)(?:\((?<scope>[a-z0-9][a-z0-9._-]*)\))?(?<bang>!)?: (?<text>\S.*)$/;
const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseSubject(subject, body = "") {
  const m = HEADER.exec(subject.trim());
  if (!m || !TYPES.includes(m.groups.type)) return null;
  return {
    type: m.groups.type,
    scope: m.groups.scope ?? null,
    breaking: Boolean(m.groups.bang) || /^BREAKING[ -]CHANGE: /m.test(body),
    text: m.groups.text.trim(),
  };
}

export function sectionOf(c) {
  if (c.breaking) return "Breaking Changes";
  switch (c.type) {
    case "feat":
      return c.scope === "change" ? "Changed" : "Added";
    case "refactor":
    case "perf":
      return "Changed";
    case "fix":
      return c.scope === "security" ? "Security" : "Fixed";
    case "remove":
    case "revert":
      return "Removed";
    case "security":
      return "Security";
    case "build":
    case "chore":
      return c.scope === "deps" ? "Dependencies" : null;
    default:
      return null; // docs, test, ci
  }
}

export function lintTitle(title) {
  const errors = [];
  if (/[^\x20-\x7E]/.test(title))
    errors.push("Use English ASCII characters only (no Thai text, no emoji).");
  const parsed = parseSubject(title);
  if (!parsed)
    errors.push(
      `Start with "<type>: " or "<type>(<scope>): " where type is one of: ${TYPES.join(", ")}. ` +
        'Example: "fix: preserve LIFF login navigation".',
    );
  else if (/\.$/.test(parsed.text))
    errors.push("Do not end the title with a period.");
  if (title.length > 100)
    errors.push("Keep the title at 100 characters or fewer.");
  return errors;
}

const parseTag = (t) => {
  const m = TAG.exec(t);
  return m ? m.slice(1, 4).map(Number) : null;
};
const fmt = (v) => `v${v.join(".")}`;
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const highest = (tags) =>
  tags.map(parseTag).filter(Boolean).sort(cmp).map(fmt).at(-1) ?? null;

export function bump(prev, level) {
  if (!prev) return [0, 1, 0];
  const [major, minor, patch] = prev;
  // Before go-live (0.x) a breaking change bumps minor; v1.0.0 is cut deliberately.
  if (level === "major" && major > 0) return [major + 1, 0, 0];
  if (level === "major" || level === "minor") return [major, minor + 1, 0];
  return [major, minor, patch + 1];
}

export function bumpLevel(commits) {
  const parsed = commits.map((c) => c.parsed).filter(Boolean);
  if (parsed.some((p) => p.breaking)) return "major";
  if (parsed.some((p) => p.type === "feat" && p.scope !== "change"))
    return "minor";
  return "patch";
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// "Add greeting (#2)" + hash -> "- Add greeting (#2, c52cf75)"
function entry(text, hash) {
  const pr = / \((#\d+)\)$/.exec(text);
  const refs = [pr?.[1], hash.slice(0, 7)].filter(Boolean).join(", ");
  return `- ${cap(pr ? text.slice(0, pr.index) : text)} (${refs})`;
}

export function renderNotes({
  version,
  previous,
  date,
  env,
  repo,
  commits,
  notIncluded = [],
}) {
  const groups = new Map(SECTIONS.map((s) => [s, []]));
  for (const c of commits) {
    const section = c.parsed ? sectionOf(c.parsed) : "Other Changes";
    if (!section) continue;
    groups
      .get(section)
      .push(entry(c.parsed ? c.parsed.text : c.subject.trim(), c.hash));
  }
  const range = `${previous}...${version}`;
  const lines = [
    `# Release ${version}`,
    "",
    `Release date: ${date}`,
    `Environment: ${ENV_LABEL[env]} (${date})`,
    `Previous release: ${previous ?? "None (initial release)"}`,
  ];
  if (previous)
    lines.push(
      `Full changelog: ${repo ? `https://github.com/${repo}/compare/${range}` : range}`,
    );
  if (notIncluded.length)
    lines.push(
      `Not included: ${notIncluded.join(", ")} (released from another branch and not merged back)`,
    );
  const listed = SECTIONS.filter((s) => groups.get(s).length);
  if (!listed.length)
    lines.push("", "This release contains maintenance changes only.");
  for (const s of listed) lines.push("", `## ${s}`, ...groups.get(s));
  lines.push(
    "",
    "## Deployment Notes",
    "- Database migration: To be completed by the release owner.",
    "- Configuration change: To be completed by the release owner.",
    "",
  );
  return lines.join("\n");
}

export function promoteNotes(body, env, date) {
  const label = ENV_LABEL[env];
  const line = /^Environment: (.*)$/m;
  const m = line.exec(body);
  if (!m)
    return body.replace(/^(# .*\n)/, `$1\nEnvironment: ${label} (${date})\n`);
  if (m[1].split(", ").some((e) => e.startsWith(`${label} (`))) return body;
  return body.replace(line, `Environment: ${m[1]}, ${label} (${date})`);
}

function gitIn(cwd) {
  return (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 << 20,
    }).trim();
}

function commitsSince(git, previous) {
  const range = previous ? [`${previous}..HEAD`] : ["HEAD"];
  const out = git(
    "log",
    "--no-merges",
    "--format=%H%x1f%s%x1f%b%x1e",
    ...range,
  );
  return out
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [hash, subject, body = ""] = r.split("\x1f");
      return { hash, subject, parsed: parseSubject(subject, body) };
    });
}

export function plan({ env, cwd = process.cwd(), date, repo = null }) {
  if (!ENV_LABEL[env])
    throw new Error(`Unsupported environment "${env}" (use sit, uat or main)`);
  const git = gitIn(cwd);
  const list = (...args) =>
    git("tag", "--list", "v*", ...args)
      .split("\n")
      .filter(Boolean);
  const atHead = highest(list("--points-at", "HEAD"));
  if (atHead)
    return {
      action: "none",
      version: atHead,
      reason: "HEAD is already tagged",
    };

  const all = list().filter((t) => parseTag(t));
  const headTree = git("rev-parse", "HEAD^{tree}");
  const sameTree = highest(
    all.filter((t) => git("rev-parse", `${t}^{tree}`) === headTree),
  );
  if (sameTree)
    return env === "sit"
      ? {
          action: "none",
          version: sameTree,
          reason: "No code change since this tag",
        }
      : { action: "promote", version: sameTree };

  const merged = list("--merged", "HEAD");
  const previous = highest(merged);
  // Releases whose changes this branch does not contain, e.g. a uat hotfix that was not
  // merged back to dev. Included if: an ancestor, the same patch content (squash
  // back-merge of a clean hotfix), or a commit message line "Merged-back: vX.Y.Z" (for
  // back-merges that needed conflict resolution; put it in the PR description).
  const declared = new Set(
    [...git("log", "--format=%B", "HEAD").matchAll(/^Merged-back:(.+)$/gm)]
      .flatMap((m) => m[1].split(/[\s,]+/))
      .filter(Boolean),
  );
  const missing = (t) =>
    !declared.has(t) &&
    git(
      "log",
      "--right-only",
      "--cherry-pick",
      "--no-merges",
      "--format=%H",
      `HEAD...${t}`,
    ) !== "";
  const notIncluded = all
    .filter((t) => !merged.includes(t) && missing(t))
    .map(parseTag)
    .sort(cmp)
    .map(fmt);
  const commits = commitsSince(git, previous);
  const level = bumpLevel(commits);
  const taken = new Set(all);
  let next = bump(previous && parseTag(previous), level);
  while (taken.has(fmt(next))) next = [next[0], next[1], next[2] + 1];
  const version = fmt(next);
  return {
    action: "create",
    version,
    previous,
    level,
    notIncluded,
    notes: renderNotes({
      version,
      previous,
      date,
      env,
      repo,
      commits,
      notIncluded,
    }),
  };
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function main() {
  const today = new Date().toISOString().slice(0, 10);
  const cmd = process.argv[2];
  if (cmd === "lint-title") {
    const title = process.env.PR_TITLE ?? "";
    const errors = lintTitle(title);
    if (errors.length) {
      console.error(`Pull request title is not valid: "${title}"`);
      for (const e of errors) console.error(`- ${e}`);
      console.error(
        "See the commit conventions: type prefix, English ASCII, no trailing period.",
      );
      process.exit(1);
    }
    console.log("Pull request title is valid.");
    return;
  }
  if (cmd === "plan") {
    const result = plan({
      env: arg("env"),
      date: arg("date") ?? today,
      repo: arg("repo") ?? null,
    });
    const out = arg("out");
    if (out) {
      mkdirSync(out, { recursive: true });
      if (result.notes) writeFileSync(join(out, "notes.md"), result.notes);
    }
    if (result.notIncluded?.length)
      console.log(
        `::warning::${result.version} does not contain ${result.notIncluded.join(", ")}. ` +
          'Merge them back into dev; if conflicts were resolved, add a line "Merged-back: <tag>" to the PR description.',
      );
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `action=${result.action}\nversion=${result.version}\n`,
      );
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `Release action: ${result.action} ${result.version}\n\n${result.notes ?? result.reason ?? ""}\n`,
      );
    const { notes, ...summary } = result;
    console.log(JSON.stringify(summary));
    if (notes) console.log(notes);
    return;
  }
  if (cmd === "promote-notes") {
    process.stdout.write(
      promoteNotes(readFileSync(0, "utf8"), arg("env"), arg("date") ?? today),
    );
    return;
  }
  console.error(
    "Usage: release.mjs lint-title | plan --env <sit|uat|main> | promote-notes --env <uat|main>",
  );
  process.exit(2);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
