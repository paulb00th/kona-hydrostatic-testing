import { readFile } from 'node:fs/promises';
import { validatePrices } from './prices.js';
validatePrices(JSON.parse(await readFile(new URL('../../data/prices.json', import.meta.url), 'utf8')));
console.log('All existing prices are valid.');
