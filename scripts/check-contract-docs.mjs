import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const libSrc = fs.readFileSync(path.join(root, 'contracts/soroban/src/lib.rs'), 'utf8');
const docSrc = fs.readFileSync(path.join(root, 'docs/CONTRACT_REFERENCE.md'), 'utf8');

const pubFns = [...libSrc.matchAll(/^\s*pub fn (\w+)\s*\(/gm)].map((m) => m[1]);
const missing = pubFns.filter((name) => !docSrc.includes(`\`${name}(`));

if (missing.length > 0) {
  console.error(`Missing ${missing.length} pub fn(s) in docs/CONTRACT_REFERENCE.md:\n- ${missing.join('\n- ')}`);
  process.exit(1);
}

console.log(`OK: all ${pubFns.length} pub fn(s) in contracts/soroban/src/lib.rs are documented in docs/CONTRACT_REFERENCE.md.`);
