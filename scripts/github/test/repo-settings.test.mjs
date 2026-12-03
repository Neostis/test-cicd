import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHECKS,
  RELEASE_BRANCHES,
  RELEASE_ENV,
  RELEASE_KEY_SECRET,
  rulesets,
  settingsPlan,
} from "../repo-settings.mjs";

const byName = (name, opts) => rulesets(opts).find((r) => r.name === name);
const rule = (rs, type) => rs.rules.find((r) => r.type === type);

test("dev is squash-only and requires the PR title check", () => {
  const dev = byName("dev");
  assert.deepEqual(rule(dev, "pull_request").parameters.allowed_merge_methods, [
    "squash",
  ]);
  const contexts = rule(
    dev,
    "required_status_checks",
  ).parameters.required_status_checks.map((c) => c.context);
  assert.deepEqual(contexts.sort(), [
    "frontend-regression",
    "pr-title",
    "validate",
  ]);
});

test("environment branches never squash and do not require the dev-only title check", () => {
  const env = byName("environments");
  assert.deepEqual(env.conditions.ref_name.include, [
    "refs/heads/sit",
    "refs/heads/uat",
    "refs/heads/main",
  ]);
  assert.deepEqual(rule(env, "pull_request").parameters.allowed_merge_methods, [
    "merge",
  ]);
  const contexts = rule(
    env,
    "required_status_checks",
  ).parameters.required_status_checks.map((c) => c.context);
  assert.ok(!contexts.includes(CHECKS.title));
});

test("only the release deploy key may create, move or delete v* tags", () => {
  const tags = byName("release-tags");
  assert.equal(tags.target, "tag");
  assert.deepEqual(tags.conditions.ref_name.include, ["refs/tags/v*"]);
  // The GitHub Actions app is rejected as a bypass actor outside its owner org (HTTP 422).
  assert.deepEqual(tags.bypass_actors, [
    { actor_id: null, actor_type: "DeployKey", bypass_mode: "always" },
  ]);
  assert.deepEqual(tags.rules.map((r) => r.type).sort(), [
    "creation",
    "deletion",
    "update",
  ]);
});

test("the release workflow pushes tags with the deploy key from the release environment", () => {
  const wf = readFileSync(
    new URL("../../../.github/workflows/release.yml", import.meta.url),
    "utf8",
  );
  assert.match(wf, new RegExp(`^ {4}environment: ${RELEASE_ENV}$`, "m"));
  assert.match(
    wf,
    new RegExp(`ssh-key: \\$\\{\\{ secrets\\.${RELEASE_KEY_SECRET} \\}\\}`),
  );
  const steps = settingsPlan({ repo: "org/r" });
  const env = steps.find(
    (s) => s.path === `repos/org/r/environments/${RELEASE_ENV}`,
  );
  assert.deepEqual(env.body.deployment_branch_policy, {
    protected_branches: false,
    custom_branch_policies: true,
  });
  assert.deepEqual(
    steps
      .filter((s) => s.method === "UPSERT_BRANCH_POLICY")
      .map((s) => s.body.name),
    RELEASE_BRANCHES,
  );
});

test("approvals are configurable for a solo test repository", () => {
  assert.equal(
    rule(byName("dev", { approvals: 0 }), "pull_request").parameters
      .required_approving_review_count,
    0,
  );
  assert.equal(
    rule(byName("dev"), "pull_request").parameters
      .required_approving_review_count,
    1,
  );
});

test("required check names match the workflow job ids", () => {
  const read = (f) =>
    readFileSync(
      new URL(`../../../.github/workflows/${f}`, import.meta.url),
      "utf8",
    );
  assert.match(read("aws-dev-checks.yml"), /^ {2}validate:$/m);
  assert.match(read("aws-dev-checks.yml"), /^ {2}frontend-regression:$/m);
  assert.match(read("pr-title.yml"), /^ {2}pr-title:$/m);
});

test("plan validates the repository name and marks secret scanning optional", () => {
  assert.throws(() => settingsPlan({}));
  const steps = settingsPlan({ repo: "org/test-repo" });
  assert.ok(steps.every((s) => s.path.startsWith("repos/org/test-repo")));
  assert.equal(
    steps.find((s) => s.what.startsWith("Secret scanning")).optional,
    true,
  );
  assert.equal(steps.filter((s) => s.method === "UPSERT_RULESET").length, 3);
});
