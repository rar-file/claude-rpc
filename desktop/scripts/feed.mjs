// Writes the two update feeds for a release folder:
//   latest.json  for this app (signed; see plugins.updater in tauri.conf.json)
//   latest.yml   for the Electron version people may still have, so it updates to this one
//
//   node desktop/scripts/feed.mjs <version> <folder with the installers and their .sig files>
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [version, dir] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+/.test(version || '') || !dir) throw new Error('usage: feed.mjs <version> <folder>');
const setup = `claude-rpc-${version}-x64-setup.exe`;
const mac = `claude-rpc-${version}-arm64.app.tar.gz`;
const now = new Date().toISOString();

const entry = (file) => ({
  signature: readFileSync(join(dir, `${file}.sig`), 'utf8').trim(),
  url: `https://github.com/rar-file/claude-rpc/releases/download/v${version}/${file}`,
});
const platforms = { 'windows-x86_64': entry(setup), 'darwin-aarch64': entry(mac) };
writeFileSync(join(dir, 'latest.json'), `${JSON.stringify({ version, pub_date: now, platforms }, null, 2)}\n`);

const sha512 = createHash('sha512').update(readFileSync(join(dir, setup))).digest('base64');
writeFileSync(join(dir, 'latest.yml'), `version: ${version}
files:
  - url: ${setup}
    sha512: ${sha512}
    size: ${statSync(join(dir, setup)).size}
path: ${setup}
sha512: ${sha512}
releaseDate: '${now}'
`);
console.log(`✓ latest.json and latest.yml for ${version}`);
