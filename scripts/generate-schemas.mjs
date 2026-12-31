import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as schema from '../packages/schema/dist/index.js';

const actor = 'packages/apify-actor/.actor/';
const standalone = 'packages/standalone/schema/';
const outputs = {
  [`${actor}input_schema.json`]: schema.toApifyInputSchema(schema.ContextractorInput, { title: 'Contextractor input' }),
  [`${actor}dataset_schema.json`]: schema.toDatasetSchema(schema.ContextractorOutput),
  [`${actor}output_schema.json`]: schema.toOutputSchema(),
  [`${actor}key_value_store_schema.json`]: schema.toKeyValueStoreSchema(),
  [`${standalone}library-input.schema.json`]: schema.toLibraryInputSchema(),
  [`${standalone}output.schema.json`]: schema.toSharedOutputSchema(),
  [`${standalone}cli-input.schema.json`]: schema.toCliInputSchema(),
  [`${standalone}cli-surface.json`]: schema.toCliSurface(),
  [`${standalone}field-presentation.json`]: schema.toFieldPresentation(),
  [`${standalone}format-presentation.json`]: schema.toFormatPresentation(),
};
const check = process.argv.includes('--check');
for (const [relative, value] of Object.entries(outputs)) {
  const filename = fileURLToPath(new URL(`../${relative}`, import.meta.url));
  const expected = `${JSON.stringify(value, null, 2)}\n`;
  if (check) {
    if (readFileSync(filename, 'utf8') !== expected) throw new Error(`Schema drift: ${relative}`);
  } else {
    writeFileSync(filename, expected);
  }
}
console.log(`${check ? 'Verified' : 'Generated'} ${Object.keys(outputs).length} schema artifacts`);
