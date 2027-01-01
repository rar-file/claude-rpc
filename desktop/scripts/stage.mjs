// Copies the built CLI (npm run build:exe) to where the app bundles it from.
import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const name = process.platform === 'win32' ? 'claude-rpc.exe' : 'claude-rpc';
const bin = new URL('desktop/bin/', root);
rmSync(bin, { recursive: true, force: true }); // never ship another system's build
mkdirSync(bin, { recursive: true });
copyFileSync(new URL(`dist/${name}`, root), new URL(name, bin));
chmodSync(new URL(name, bin), 0o755);
console.log(`✓ staged ${fileURLToPath(new URL(name, bin))}`);
