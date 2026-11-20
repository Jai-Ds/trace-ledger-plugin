#!/usr/bin/env node
// Maintainer script: set the release version in app/manifest.json and .claude-plugin/plugin.json.
// Usage: node scripts/build-manifest.mjs 1.2.0
// Claude Code only offers an update when plugin.json's version changes, so run this for every release.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version || '')) { console.error('Give a version like 1.2.0'); process.exit(1); }

const write = (p, obj) => fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n');
write(path.join(ROOT, 'app', 'manifest.json'), { version });
const pj = path.join(ROOT, '.claude-plugin', 'plugin.json');
const plugin = JSON.parse(fs.readFileSync(pj, 'utf8')); plugin.version = version;
write(pj, plugin);
console.log(`version ${version}`);
