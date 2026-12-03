// Repository settings as code (merge rules, rulesets, security features, Actions token).
// Requires an admin token for the target repository (gh auth). Dry run by default.
//
//   node scripts/github/repo-settings.mjs --repo owner/name [--approvals 1] [--default-branch dev] [--apply]
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// GitHub Actions app id. Used to pin required checks to Actions and to let the release
// workflow (GITHUB_TOKEN) create v* tags while everyone else is blocked.
export const GITHUB_ACTIONS_APP_ID = 15368;
export const CHECKS = {
  validate: "validate",
  frontend: "frontend-regression",
  title: "pr-title",
};

const checks = (names) => ({
  type: "required_status_checks",
  parameters: {
    strict_required_status_checks_policy: false,
    required_status_checks: names.map((context) => ({
      context,
      integration_id: GITHUB_ACTIONS_APP_ID,
    })),
  },
});

const pullRequest = (approvals, methods) => ({
  type: "pull_request",
  parameters: {
    required_approving_review_count: approvals,
    dismiss_stale_reviews_on_push: true,
    require_code_owner_review: false,
    require_last_push_approval: false,
    required_review_thread_resolution: true,
    allowed_merge_methods: methods,
  },
});

export function rulesets({ approvals = 1 } = {}) {
  return [
    {
      name: "dev",
      target: "branch",
      enforcement: "active",
      bypass_actors: [],
      conditions: { ref_name: { include: ["refs/heads/dev"], exclude: [] } },
      rules: [
        { type: "deletion" },
        { type: "non_fast_forward" },
        pullRequest(approvals, ["squash"]),
        checks([CHECKS.validate, CHECKS.frontend, CHECKS.title]),
      ],
    },
    {
      name: "environments",
      target: "branch",
      enforcement: "active",
      bypass_actors: [],
      conditions: {
        ref_name: {
          include: ["refs/heads/sit", "refs/heads/uat", "refs/heads/main"],
          exclude: [],
        },
      },
      rules: [
        { type: "deletion" },
        { type: "non_fast_forward" },
        pullRequest(approvals, ["merge"]),
        checks([CHECKS.validate, CHECKS.frontend]),
      ],
    },
    {
      name: "release-tags",
      target: "tag",
      enforcement: "active",
      bypass_actors: [
        {
          actor_id: GITHUB_ACTIONS_APP_ID,
          actor_type: "Integration",
          bypass_mode: "always",
        },
      ],
      conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
      rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
    },
  ];
}

export function settingsPlan({ repo, approvals = 1, defaultBranch = "dev" }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? ""))
    throw new Error("--repo owner/name is required");
  const r = `repos/${repo}`;
  return [
    {
      what: "Merge options: squash (PR title) and merge commits, no rebase, delete merged branches",
      method: "PATCH",
      path: r,
      body: {
        allow_squash_merge: true,
        allow_merge_commit: true,
        allow_rebase_merge: false,
        allow_auto_merge: false,
        allow_update_branch: true,
        delete_branch_on_merge: true,
        squash_merge_commit_title: "PR_TITLE",
        squash_merge_commit_message: "PR_BODY",
        merge_commit_title: "MERGE_MESSAGE",
        merge_commit_message: "PR_TITLE",
      },
    },
    {
      what: `Default branch: ${defaultBranch} (Dependabot alerts scan the default branch)`,
      method: "PATCH",
      path: r,
      body: { default_branch: defaultBranch },
    },
    {
      what: "Dependabot alerts",
      method: "PUT",
      path: `${r}/vulnerability-alerts`,
    },
    {
      what: "Dependabot security updates",
      method: "PUT",
      path: `${r}/automated-security-fixes`,
    },
    {
      what: "Actions GITHUB_TOKEN read-only by default; workflows cannot approve PRs",
      method: "PUT",
      path: `${r}/actions/permissions/workflow`,
      body: {
        default_workflow_permissions: "read",
        can_approve_pull_request_reviews: false,
      },
    },
    {
      what: "Secret scanning + push protection (private repos need GitHub Secret Protection)",
      method: "PATCH",
      path: r,
      optional: true,
      body: {
        security_and_analysis: {
          secret_scanning: { status: "enabled" },
          secret_scanning_push_protection: { status: "enabled" },
        },
      },
    },
    ...rulesets({ approvals }).map((rs) => ({
      what: `Ruleset "${rs.name}"`,
      method: "UPSERT_RULESET",
      path: `${r}/rulesets`,
      body: rs,
    })),
  ];
}

function gh(method, path, body) {
  const args = [
    "api",
    "--method",
    method,
    path,
    "-H",
    "Accept: application/vnd.github+json",
  ];
  if (body) args.push("--input", "-");
  return execFileSync("gh", args, {
    input: body ? JSON.stringify(body) : undefined,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function apply(step) {
  if (step.method !== "UPSERT_RULESET")
    return gh(step.method, step.path, step.body);
  const existing = JSON.parse(gh("GET", step.path)).find(
    (x) => x.name === step.body.name,
  );
  return existing
    ? gh("PUT", `${step.path}/${existing.id}`, step.body)
    : gh("POST", step.path, step.body);
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function main() {
  const steps = settingsPlan({
    repo: arg("repo"),
    approvals: Number(arg("approvals") ?? 1),
    defaultBranch: arg("default-branch") ?? "dev",
  });
  const doApply = process.argv.includes("--apply");
  let failed = 0;
  for (const s of steps) {
    if (!doApply) {
      console.log(`[dry-run] ${s.method} ${s.path}  # ${s.what}`);
      if (s.body) console.log(JSON.stringify(s.body, null, 2));
      continue;
    }
    try {
      apply(s);
      console.log(`[ok] ${s.what}`);
    } catch (e) {
      const msg = String(e.stderr || e.message)
        .trim()
        .split("\n")[0];
      console.log(`[${s.optional ? "skipped" : "FAILED"}] ${s.what}: ${msg}`);
      if (!s.optional) failed++;
    }
  }
  if (!doApply)
    console.log("\nDry run only. Re-run with --apply (admin token required).");
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
