#!/usr/bin/env node
// Writes public/_headers from core/headers.js and site.config.json. Run it after changing an origin in site.config.json;
// scripts/check-layers.mjs fails while the two differ.
import { readFileSync, writeFileSync } from 'node:fs';
import { readConfig } from '../core/config.js';
import { headersFile } from '../core/headers.js';

const root = new URL('../', import.meta.url);
const cfg = readConfig(JSON.parse(readFileSync(new URL('site.config.json', root), 'utf8')));
writeFileSync(new URL('public/_headers', root), headersFile(cfg));
console.log('public/_headers written');
