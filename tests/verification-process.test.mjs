import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [stackScript, makefile] = await Promise.all([
  readFile(new URL("../scripts/e2e-stack.mjs", import.meta.url), "utf8"),
  readFile(new URL("../Makefile", import.meta.url), "utf8")
]);
const [pullRequestWorkflow, releaseWorkflow, deploymentWorkflow, firefoxPublisher] = await Promise.all([
  readFile(new URL("../.github/workflows/pr.yml", import.meta.url), "utf8"),
  readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"),
  readFile(new URL("../.github/workflows/deploy.yml", import.meta.url), "utf8"),
  readFile(new URL("../scripts/publish-firefox.mjs", import.meta.url), "utf8")
]);

test("local e2e stack always rebuilds the source-backed API image", () => {
  assert.match(stackScript, /composeArgs, "up", "-d", "--build", "--wait"/);
});

test("ephemeral staging rebuilds by default and only reuses an explicit candidate", () => {
  assert.match(makefile, /build_flag=--build/);
  assert.match(makefile, /STAGING_NO_BUILD/);
  assert.match(makefile, /build_flag=--no-build/);
});

test("store workflows validate packages and the PR gate exercises the exact Chrome ZIP", () => {
  for (const workflow of [pullRequestWorkflow, releaseWorkflow]) {
    assert.match(workflow, /validate-extension-package\.mjs/);
  }
  assert.match(pullRequestWorkflow, /make package-test PACKAGE=.*find candidate\/chrome/);
  assert.match(makefile, /NOVEL_EXTENSION_DIR=.*test:e2e:package/);
});

test("the PR compatibility matrix has the base history and a disposable database", () => {
  const job = pullRequestWorkflow.split("\n  test:")[1].split("\n  build-api:")[0];
  assert.match(job, /fetch-depth: 0/);
  assert.match(job, /NOVEL_COMPATIBILITY_BASE: .*github\.event\.pull_request\.base\.sha/);
  assert.match(job, /CATALOG_TEST_DATABASE_URL: .*job\.services\.catalog-db/);
  assert.match(job, /run: npm run verify:quick/);
});

test("the aggregate PR gate scans and exercises the exact API candidate", () => {
  assert.match(pullRequestWorkflow, /name: API image and vulnerability scan/);
  assert.match(pullRequestWorkflow, /uses: aquasecurity\/trivy-action@[a-f0-9]{40}/);
  assert.match(pullRequestWorkflow, /STAGING_NO_BUILD: "1"/);
  assert.match(pullRequestWorkflow, /needs:\s*\[\s*test,\s*build-api,\s*build-better-auth,\s*integration,/);
});

test("the API deploys only the digest that main already built and regression-tested", () => {
  assert.match(deploymentWorkflow, /make api-test/);
  assert.match(deploymentWorkflow, /Require a passing build for this commit/);
  assert.match(deploymentWorkflow, /environment: production/);
  assert.match(deploymentWorkflow, /if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(deploymentWorkflow, /release-manifest|NOVEL_TRACKER_SAFARI/);
  assert.match(makefile, /api-test: STAGING_E2E = 0/);
});

test("store publishing is approved once, verifies the bound candidate, and tags last", () => {
  assert.match(releaseWorkflow, /git ls-remote --exit-code --tags origin "refs\/tags\/v\$\{version\}"/);
  assert.match(releaseWorkflow, /environment: production/);
  assert.equal(releaseWorkflow.match(/environment: production/g).length, 1);
  // Every job that verifies the manifest needs full history for the Apple
  // build number; a shallow checkout counts one commit and fails the verify.
  const verifyingJobs = releaseWorkflow.split(/\n  [a-z-]+:\n/).filter((job) => job.includes("release-manifest.mjs verify"));
  assert.equal(verifyingJobs.length, 4);
  for (const job of verifyingJobs) assert.match(job, /fetch-depth: 0/);
  assert.match(releaseWorkflow, /needs: \[version, publish-chrome, publish-firefox, publish-safari\]/);
  assert.match(releaseWorkflow, /unzip -q release-candidate\/safari\/\*\.zip -d build\/safari-xcode/);
  assert.doesNotMatch(releaseWorkflow, /RELEASES_ENABLED|NOVEL_API_IMAGE|workflow_dispatch/);
  assert.doesNotMatch(firefoxPublisher, /\bnpx\b/);
  assert.match(firefoxPublisher, /'npm',[\s\S]*'exec',[\s\S]*'web-ext'/);
});

test("native listing capture is manual and publishers use the committed bundle", async () => {
  const manual = await readFile(new URL("../.github/workflows/listing.yml", import.meta.url), "utf8");
  assert.match(manual, /workflow_dispatch:/);
  assert.doesNotMatch(manual, /pull_request:|workflow_call:|^  push:/m);
  for (const workflow of [pullRequestWorkflow, releaseWorkflow]) {
    assert.doesNotMatch(workflow, /listing\.yml|assets:all|store:(screenshots|assets|duo|desktop)/);
    assert.match(workflow, /npm run store:bundle/);
  }
  assert.match(pullRequestWorkflow, /npm run store:layouts/);
  assert.match(releaseWorkflow, /mv build\/listing candidate\/listing/);
});

for (const [lookup, existing, expected, success] of [
  ["absent", false, ["push", "create"], true],
  ["matching", false, ["create"], true],
  ["matching", true, ["upload"], true],
  ["different", true, [], false],
  ["error", false, [], false]
]) {
  test(`release finalization with ${lookup} tag and existing release ${existing}`, () => {
    const result = spawnSync("bash", ["-c", `
      git() {
        case "$1" in
          ls-remote)
            case "$LOOKUP" in
              absent) return 2 ;;
              error) return 128 ;;
              matching) echo "abc refs/tags/v1.2.3" ;;
              different) echo "def refs/tags/v1.2.3" ;;
            esac ;;
          push) echo push ;;
          *) exit 99 ;;
        esac
      }
      gh() {
        if [[ "$2" == view ]]; then [[ "$EXISTING" == true ]]; else echo "$2"; fi
      }
      source scripts/finalize-release.sh
    `], {
      cwd: new URL("../", import.meta.url), encoding: "utf8",
      env: { VERSION: "1.2.3", GITHUB_SHA: "abc", LOOKUP: lookup, EXISTING: String(existing) }
    });
    assert.equal(result.status === 0, success, result.stderr);
    assert.deepEqual(result.stdout.trim().split("\n").filter(Boolean), expected);
  });
}

test("the push job compares the pre-push registry and restricts each scan to one new site", async () => {
  const workflow = await readFile(new URL("../.github/workflows/live-site-check.yml", import.meta.url), "utf8");
  assert.match(workflow, /push:\s+branches: \[main\]/);
  assert.match(workflow, /ref: \$\{\{ github.event.before \}\}/);
  assert.match(workflow, /new-sites:\s+if: github\.event_name == 'push'/);
  assert.doesNotMatch(workflow, /github\.run_attempt == 1/);
  assert.match(workflow, /GITHUB_RUN_ATTEMPT > 1/);
  assert.match(workflow, /export COMPLETED_REPORTS=/);
  assert.match(workflow, /node scripts\/new-kindle-sites.mjs/);
  assert.match(workflow, /npm run scan:kindle -- "\$SITE_ID"/);
  assert.match(workflow, /fail-fast: false/);
});

test("holding Apple still requires both accepted browsers before tagging", () => {
  assert.ok(releaseWorkflow.includes("apple: ${{ steps.plan.outputs.apple }}"));
  const [, safari, tag] = releaseWorkflow.split(/\n  (?:publish-safari|tag):\n/);
  assert.ok(safari.includes("if: needs.version.outputs.apple == 'app-store' || needs.version.outputs.apple == 'testflight'"));
  assert.ok(tag.includes("needs.publish-chrome.result == 'success' && needs.publish-firefox.result == 'success'"));
  assert.ok(tag.includes("needs.version.outputs.apple == 'hold' && needs.publish-safari.result == 'skipped'"));
  assert.ok(tag.includes("needs.version.outputs.apple != 'hold' && needs.publish-safari.result == 'success'"));
});
