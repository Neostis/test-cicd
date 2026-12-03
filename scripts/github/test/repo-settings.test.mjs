import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHECKS,
  GITHUB_ACTIONS_APP_ID,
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

test("only GitHub Actions may create, move or delete v* tags", () => {
  const tags = byName("release-tags");
  assert.equal(tags.target, "tag");
  assert.deepEqual(tags.conditions.ref_name.include, ["refs/tags/v*"]);
  assert.deepEqual(tags.bypass_actors, [
    {
      actor_id: GITHUB_ACTIONS_APP_ID,
      actor_type: "Integration",
      bypass_mode: "always",
    },
  ]);
  assert.deepEqual(tags.rules.map((r) => r.type).sort(), [
    "creation",
    "deletion",
    "update",
  ]);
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
