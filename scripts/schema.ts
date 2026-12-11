import fs from 'node:fs';
import path from 'node:path';
import { buildSchema } from '../packages/core/src/schema.ts';

const file = path.resolve(import.meta.dirname, '../schema/qa-standard.schema.json');
fs.writeFileSync(file, JSON.stringify(buildSchema(), null, 2) + '\n');
console.log(`Wrote ${path.relative(process.cwd(), file)}`);
