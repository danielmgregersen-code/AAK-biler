// Importér data fra en JSON-fil (lavet med tools/masterark_til_json.py).
// Brug:  npm run import -- sti/til/import.json [standard-PIN]
import fs from 'node:fs';
import { importData } from './import-lib.js';

const [file, pin = '1234'] = process.argv.slice(2);
if (!file) {
  console.error('Brug: npm run import -- sti/til/import.json [standard-PIN til nye brugere]');
  process.exit(1);
}
importData(JSON.parse(fs.readFileSync(file, 'utf8')), { standardPin: pin });
