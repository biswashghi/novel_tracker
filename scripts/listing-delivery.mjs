import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function changes(plan, digests, previous) {
  return Object.fromEntries(Object.entries(digests).map(([store, digest]) => {
    const enabled = !(['ios', 'mac'].includes(store) && plan.apple === 'testflight');
    return [store, enabled && (plan.screenshots === true ||
      (plan.screenshots !== false && previous[store] !== digest))];
  }));
}

export function report(message) {
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
}

// Keep receipts outside the immutable candidate. A retry may find one even
// when another platform failed and no release tag exists yet.
export function receiptPath(store, dir = 'listing-results') {
  return path.resolve(dir, store + '.json');
}

export function delivered(release, store, dir) {
  const file = receiptPath(store, dir);
  if (!existsSync(file)) return false;
  const receipt = JSON.parse(readFileSync(file, 'utf8'));
  return receipt.version === release.version && receipt.digest === release.digests[store];
}

export function recordDelivery(release, store, dir) {
  const file = receiptPath(store, dir);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: release.version, commit: release.commit,
    digest: release.digests[store] }) + '\n');
  report(store + ' listing delivered for ' + release.version);
}
