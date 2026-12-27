// Runs the brochure preset's own tests (presets/brochure/tests) together with the template's.
import { readdirSync } from 'node:fs';

const dir = new URL('../presets/brochure/tests/', import.meta.url);
for (const f of readdirSync(dir).filter((n) => n.endsWith('.test.mjs'))) await import(new URL(f, dir));
