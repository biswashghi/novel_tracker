#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseToChrome } from './chrome-webstore.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const required = [
  'CHROME_WEB_STORE_EXTENSION_ID',
  'CHROME_WEB_STORE_CLIENT_ID',
  'CHROME_WEB_STORE_CLIENT_SECRET',
  'CHROME_WEB_STORE_REFRESH_TOKEN',
];

const missing = required.filter((key) => !process.env[key]);
if (missing.length > 0) {
  console.error(`Missing Chrome Web Store configuration: ${missing.join(', ')}`);
  process.exit(1);
}

const zipPath = process.argv[2];
if (!zipPath) {
  console.error('Usage: node scripts/publish-chrome.mjs <path-to-zip>');
  process.exit(1);
}

const extensionId = process.env.CHROME_WEB_STORE_EXTENSION_ID;
const clientId = process.env.CHROME_WEB_STORE_CLIENT_ID;
const clientSecret = process.env.CHROME_WEB_STORE_CLIENT_SECRET;
const refreshToken = process.env.CHROME_WEB_STORE_REFRESH_TOKEN;

const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/x-www-form-urlencoded',
  },
  body: new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  }),
});

if (!tokenResponse.ok) {
  const errorText = await tokenResponse.text();
  throw new Error(`Failed to obtain Chrome Web Store access token: ${tokenResponse.status} ${errorText}`);
}

const tokenData = await tokenResponse.json();
const accessToken = tokenData.access_token;
if (!accessToken) {
  throw new Error('Chrome Web Store token response did not include an access token.');
}

const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const result = await releaseToChrome({
  extensionId,
  accessToken,
  version,
  zip: await readFile(zipPath),
});

console.log(result.uploaded
  ? `Uploaded ${zipPath} as ${version}.`
  : `The Chrome Web Store draft already has ${version}; publishing it without uploading again.`);
console.log(result.outcome === 'in-review'
  ? `Chrome Web Store ${version} is in review.`
  : `Submitted Chrome Web Store ${version} for review.`);
console.log(result.detail);
