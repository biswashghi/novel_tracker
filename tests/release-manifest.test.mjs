import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { rm, cp, unlink, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from "node:test";
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const script = path.join(root, 'scripts/release-manifest.mjs');
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

const temporary = await mkdtemp(path.join(tmpdir(), 'listing-test-'));
after(() => rm(temporary, {recursive: true, force: true}));
const generated = process.env.NOVEL_TRACKER_TEST_LISTING || path.join(temporary, 'listing');
if (!process.env.NOVEL_TRACKER_TEST_LISTING) {
  execFileSync(process.execPath, ['scripts/listing-assets.mjs'], {
    cwd: root, env: { ...process.env, NOVEL_TRACKER_ARTWORK_DIR: temporary }
  });
}

async function fixture() {
  const directory = await mkdtemp(path.join(temporary, 'novel-release-manifest-'));
  await cp(generated, path.join(directory, 'listing'), { recursive: true });
  const artifactDirectory = path.join(directory, 'artifacts');
  await mkdir(artifactDirectory);

  const artifacts = [
    path.join(artifactDirectory, `novel-tracker-extension-${version}.zip`),
    path.join(artifactDirectory, `novel-tracker-extension-firefox-${version}.zip`),
    path.join(artifactDirectory, `novel-tracker-safari-xcode-${version}.zip`),
  ];
  await Promise.all(artifacts.map((file, index) => writeFile(file, `artifact-${index}`)));

  return { artifacts, manifest: path.join(directory, 'release-manifest.json') };
}

function run(args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_SHA: commit },
  });
}

test('release manifest binds all store packages to one version and commit', async () => {
  const { artifacts, manifest } = await fixture();
  const created = run(['create', manifest, ...artifacts]);
  assert.equal(created.status, 0, created.stderr);

  const contents = JSON.parse(await readFile(manifest, 'utf8'));
  assert.equal(contents.commit, commit);
  const reviewed = JSON.parse(await readFile(path.join(root, 'store-assets/listing-sha256.json')));
  const actual = Object.fromEntries(contents.entries.filter(entry => entry.format).map(entry => [entry.path, entry.sha256]));
  assert.equal(Object.keys(actual).length, 52);
  assert.deepEqual(actual, reviewed);
  for (const group of ['ios', 'ipad', 'macos']) {
    const shots = Object.keys(actual).filter(name => name.startsWith(group + '/'));
    assert.equal(shots.length, 8);
    assert.deepEqual(shots.slice(0, 3), ['01-save', '02-resume', '03-updates'].map(name => group + '/' + name + '.jpg'));
    if (group !== 'ios') assert.equal(shots[4], group + '/05-appearance.jpg');
  }
  const browser = Object.keys(actual).filter(name => name.startsWith('browser/'));
  assert.deepEqual(browser, ['01-save', '02-resume', '03-updates', '04-appearance', '05-dark', '06-search', '07-edit', '08-history'].map(name => 'browser/' + name + '.jpg'));
  const chrome = execFileSync('unzip', ['-Z1', path.join(generated, 'chrome-' + version + '.zip')], { encoding: 'utf8' });
  assert.deepEqual(chrome.trim().split('\n').filter(name => name.startsWith('browser/')), browser.slice(0, 5));
  assert.ok(Number.isInteger(contents.appleBuildNumber));
  assert.match(contents.schemaMigration.version, /^\d{4}_/);
  assert.deepEqual(
    contents.artifacts.map(({ platform }) => platform),
    ['chrome', 'firefox', 'safari'],
  );

  const verified = run(['verify', manifest]);
  assert.equal(verified.status, 0, verified.stderr);
});

test('release manifest verification rejects a changed package', async () => {
  const { artifacts, manifest } = await fixture();
  assert.equal(run(['create', manifest, ...artifacts]).status, 0);
  await writeFile(artifacts[0], 'tampered');

  const verified = run(['verify', manifest]);
  assert.notEqual(verified.status, 0);
  assert.match(verified.stderr, /verification failed for chrome/);
});

test('listing verification rejects reordering, extra files, altered images and missing captures', async () => {
  const { artifacts, manifest } = await fixture();
  assert.equal(run(['create', manifest, ...artifacts]).status, 0);
  const original = await readFile(manifest);
  const edited = JSON.parse(original);
  edited.entries.reverse();
  await writeFile(manifest, JSON.stringify(edited));
  assert.match(run(['verify', manifest]).stderr, /Listing verification failed/);
  await writeFile(manifest, original);
  const listing = path.join(path.dirname(manifest), 'listing');
  const extra = path.join(listing, 'extra.txt');
  await writeFile(extra, 'unexpected');
  assert.notEqual(run(['verify', manifest]).status, 0);
  await unlink(extra);
  const shot = path.join(listing, 'ios/01-save.jpg');
  await writeFile(shot, Buffer.concat([await readFile(shot), Buffer.from([1])]));
  assert.notEqual(run(['verify', manifest]).status, 0);
  await unlink(shot);
  assert.notEqual(run(['verify', manifest]).status, 0);
});
