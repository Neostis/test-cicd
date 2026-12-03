import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bump,
  lintTitle,
  parseSubject,
  plan,
  promoteNotes,
  renderNotes,
  sectionOf,
} from "../release.mjs";

test("parses conventional subjects and rejects others", () => {
  assert.deepEqual(parseSubject("feat(liff): add passport entry"), {
    type: "feat",
    scope: "liff",
    breaking: false,
    text: "add passport entry",
  });
  assert.equal(parseSubject("feat!: drop v1 sessions").breaking, true);
  assert.equal(
    parseSubject("fix: rotate keys", "BREAKING CHANGE: old keys rejected")
      .breaking,
    true,
  );
  assert.equal(parseSubject("Merge pull request #3 from org/dev"), null);
  assert.equal(parseSubject("feature: not a type"), null);
  assert.equal(parseSubject("fix:missing space"), null);
});

test("maps commit types to release note sections", () => {
  const s = (subject) => sectionOf(parseSubject(subject));
  assert.equal(s("feat: a"), "Added");
  assert.equal(s("feat(change): a"), "Changed");
  assert.equal(s("refactor: a"), "Changed");
  assert.equal(s("perf: a"), "Changed");
  assert.equal(s("fix: a"), "Fixed");
  assert.equal(s("fix(security): a"), "Security");
  assert.equal(s("security: a"), "Security");
  assert.equal(s("remove: a"), "Removed");
  assert.equal(s("revert: a"), "Removed");
  assert.equal(s("chore(deps): a"), "Dependencies");
  assert.equal(s("build(deps): a"), "Dependencies");
  assert.equal(s("feat!: a"), "Breaking Changes");
  for (const hidden of ["docs: a", "test: a", "ci: a", "chore: a", "build: a"])
    assert.equal(s(hidden), null, hidden);
});

test("bumps versions; breaking changes stay in 0.x until go-live", () => {
  assert.deepEqual(bump(null, "patch"), [0, 1, 0]);
  assert.deepEqual(bump([0, 1, 0], "patch"), [0, 1, 1]);
  assert.deepEqual(bump([0, 1, 3], "minor"), [0, 2, 0]);
  assert.deepEqual(bump([0, 4, 1], "major"), [0, 5, 0]);
  assert.deepEqual(bump([1, 4, 1], "major"), [2, 0, 0]);
});

test("lints pull request titles", () => {
  assert.deepEqual(lintTitle("fix: preserve LIFF login navigation"), []);
  assert.deepEqual(
    lintTitle("chore(deps): bump the minor-and-patch group"),
    [],
  );
  assert.equal(lintTitle("แก้ login").length > 0, true);
  assert.equal(lintTitle("feat: add login 🚀").length > 0, true);
  assert.equal(lintTitle("Update login page").length > 0, true);
  assert.equal(lintTitle("fix: trailing period.").length > 0, true);
  assert.equal(lintTitle(`fix: ${"x".repeat(100)}`).length > 0, true);
});

test("renders formal notes: section order, no empty sections, no emoji", () => {
  const commits = [
    ["1111111aaaa", "fix: preserve login navigation"],
    ["2222222bbbb", "feat: start journey with passport (#12)"],
    ["3333333cccc", "docs: update handoff"],
    ["4444444dddd", "Quick tweak"],
    ["5555555eeee", "feat!: require re-authentication"],
  ].map(([hash, subject]) => ({
    hash,
    subject,
    parsed: parseSubject(subject),
  }));
  const notes = renderNotes({
    version: "v0.2.0",
    previous: "v0.1.0",
    date: "2026-12-10",
    env: "sit",
    repo: "org/repo",
    commits,
  });
  assert.match(notes, /^# Release v0\.2\.0\n/);
  assert.match(notes, /\nEnvironment: SIT \(2026-12-10\)\n/);
  assert.match(
    notes,
    /Full changelog: https:\/\/github\.com\/org\/repo\/compare\/v0\.1\.0\.\.\.v0\.2\.0/,
  );
  const order = [
    "## Breaking Changes",
    "## Added",
    "## Fixed",
    "## Other Changes",
    "## Deployment Notes",
  ].map((h) => notes.indexOf(h));
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])));
  assert.ok(!notes.includes("## Changed"));
  assert.ok(!notes.includes("handoff"));
  assert.match(notes, /- Start journey with passport \(#12, 2222222\)\n/);
  assert.match(notes, /- Quick tweak \(4444444\)/);
  assert.doesNotMatch(notes, /[^\x00-\x7F]/);
});

test("records promotions on the Environment line once", () => {
  const body =
    "# Release v0.2.0\n\nRelease date: 2026-12-10\nEnvironment: SIT (2026-12-10)\n";
  const uat = promoteNotes(body, "uat", "2026-12-12");
  assert.match(uat, /Environment: SIT \(2026-12-10\), UAT \(2026-12-12\)\n/);
  assert.equal(promoteNotes(uat, "uat", "2026-12-13"), uat);
  assert.match(
    promoteNotes(uat, "main", "2026-12-20"),
    /UAT \(2026-12-12\), Production \(2026-12-20\)/,
  );
});

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "release-test-"));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
  let n = 0;
  const commit = (subject) => {
    writeFileSync(join(dir, `f${n++}.txt`), subject);
    git("add", "-A");
    git("commit", "-q", "-m", subject);
  };
  git("init", "-q", "-b", "dev");
  return {
    dir,
    git,
    commit,
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("plans releases across sit, uat and hotfixes in a real git repo", () => {
  const r = repo();
  try {
    const at = (env) => plan({ env, cwd: r.dir, date: "2026-12-10" });
    r.commit("feat: first page");
    r.git("checkout", "-q", "-b", "sit");
    let p = at("sit");
    assert.equal(p.action, "create");
    assert.equal(p.version, "v0.1.0");
    assert.equal(p.previous, null);
    r.git("tag", "-a", "v0.1.0", "-m", "v0.1.0");
    assert.equal(at("sit").action, "none", "re-run on a tagged HEAD");

    // dev -> sit with a fix and a docs change
    r.git("checkout", "-q", "dev");
    r.commit("fix: login loop");
    r.commit("docs: notes");
    r.git("checkout", "-q", "sit");
    r.git("merge", "-q", "--no-ff", "dev", "-m", "Merge dev");
    p = at("sit");
    assert.equal(p.version, "v0.1.1");
    assert.equal(p.level, "patch");
    assert.match(p.notes, /- Login loop \(/);
    assert.doesNotMatch(p.notes, /Merge dev|- Notes/);
    r.git("tag", "-a", "v0.1.1", "-m", "v0.1.1");
    r.git("commit", "-q", "--allow-empty", "-m", "ci: retrigger");
    assert.equal(at("sit").action, "none", "no code change since v0.1.1");

    // sit -> uat with a merge commit: same tree, promote the existing tag
    r.git("checkout", "-q", "-b", "uat", "v0.1.0");
    r.git("merge", "-q", "--no-ff", "sit", "-m", "Merge sit");
    p = at("uat");
    assert.deepEqual([p.action, p.version], ["promote", "v0.1.1"]);

    // hotfix directly on uat creates the next patch
    r.commit("fix: hotfix on uat");
    p = at("uat");
    assert.deepEqual([p.action, p.version], ["create", "v0.1.2"]);
    r.git("tag", "-a", "v0.1.2", "-m", "v0.1.2");

    // sit does not reuse a tag number already taken by the hotfix
    r.git("checkout", "-q", "sit");
    r.commit("fix: another fix on sit");
    p = at("sit");
    assert.deepEqual([p.action, p.version], ["create", "v0.1.3"]);
    assert.deepEqual(p.notIncluded, ["v0.1.2"], "uat hotfix not merged back");
    assert.match(p.notes, /\nNot included: v0\.1\.2 \(/);
    r.git("tag", "-a", "v0.1.3", "-m", "v0.1.3");

    // the warning stays until the hotfix is merged back, then disappears
    r.commit("fix: yet another fix on sit");
    assert.deepEqual(at("sit").notIncluded, ["v0.1.2"]);
    r.git("checkout", "-q", "-b", "probe");
    r.git("cherry-pick", "v0.1.2^{commit}"); // same patch as a squash back-merge
    assert.deepEqual(at("sit").notIncluded, []);
    r.git("checkout", "-q", "sit");
    // a conflict-resolved back-merge has a different patch: declared in the message
    r.commit("fix: merge back hotfix\n\nMerged-back: v0.1.2");
    assert.deepEqual(at("sit").notIncluded, []);

    // a feature bumps minor
    r.commit("feat: payments page");
    assert.equal(at("sit").version, "v0.2.0");
  } finally {
    r.done();
  }
});
