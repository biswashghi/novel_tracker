// Runs after all publishers selected for this version have succeeded.
import { readFileSync, writeFileSync } from 'node:fs';
import { delivered, report } from './listing-delivery.mjs';

const manifest = JSON.parse(readFileSync('release-candidate/release-manifest.json'));
const published = { ...manifest.previous };
for (const store of ['firefox', 'mac', 'ios']) {
  if (manifest.replace[store] && delivered(manifest, store)) {
    published[store] = manifest.digests[store];
  } else if (manifest.replace[store]) {
    report(store + ' has no matching listing receipt. Retaining the previous baseline.');
  }
}
report('Packages accepted. Chrome dashboard completion is recorded separately.');
writeFileSync('listing-results.json', JSON.stringify({ version: manifest.version, published }, null, 2) + '\n');
