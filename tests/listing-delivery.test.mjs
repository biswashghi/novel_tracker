import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fingerprints } from '../scripts/listing-assets.mjs';
import { changes, delivered, recordDelivery } from '../scripts/listing-delivery.mjs';

const entries = ['a', 'b'].map((sha256, i) => ({ group: 'browser', locale: 'en-US', order: i+1, sha256 }));
const digests = fingerprints(entries);
const plan = { screenshots: 'changed', apple: 'app-store' };
test('ordered listing hashes respect store overrides, locale and TestFlight', () => {
  assert.ok(Object.values(changes(plan, digests, {})).every(Boolean));
  assert.ok(!Object.values(changes(plan, digests, digests)).some(Boolean));
  assert.ok(Object.values(changes({ ...plan, screenshots: true }, digests, digests)).every(Boolean));
  assert.ok(!Object.values(changes({ ...plan, screenshots: false }, digests, {})).some(Boolean));
  assert.deepEqual(changes({ apple: 'hold', screenshots: true }, digests, {}), {
    ios: false, mac: false, chrome: true, firefox: true
  });
  assert.deepEqual(changes({ apple: 'testflight', screenshots: true }, digests, {}), {
    ios: false, mac: false, chrome: true, firefox: true
  });
  assert.notEqual(fingerprints([...entries].reverse()).firefox, digests.firefox);
  assert.notEqual(fingerprints(entries.map(e => ({ ...e, locale: 'de' }))).firefox, digests.firefox);
  assert.equal(fingerprints(entries.map(e => ({ ...e, date: 'now' }))).firefox, digests.firefox);
});

test('only an acknowledged listing is skipped when another publisher needs a retry', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'receipts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const release = { version: '1.0.0', digests };
  recordDelivery(release, 'firefox', dir);
  assert.ok(delivered(release, 'firefox', dir));
  assert.ok(!delivered(release, 'ios', dir));
  assert.ok(!delivered({ ...release, version: '1.1.0' }, 'firefox', dir));
  assert.ok(!delivered({ ...release, digests: fingerprints([...entries].reverse()) }, 'firefox', dir));
});

test('Firefox-only previews do not trigger a Chrome screenshot update', () => {
  const updated = fingerprints([...entries, { ...entries[0], order: 6, sha256: 'search' }]);
  assert.equal(updated.chrome, digests.chrome);
  assert.notEqual(updated.firefox, digests.firefox);
});
