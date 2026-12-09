import catalog from '../catalog.json' with { type: 'json' };
export { catalog };
export const PRICE_PATH = 'data/prices.json';
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function validatePrices(prices) {
  const ids = catalog.map(item => item.id);
  if (!prices || typeof prices !== 'object' || Array.isArray(prices) ||
      Object.keys(prices).length !== ids.length ||
      ids.some(id => !Object.hasOwn(prices, id))) {
    throw new HttpError(400, 'Only the existing price fields can be updated.');
  }
  for (const id of ids) {
    if (!Number.isSafeInteger(prices[id]) || prices[id] < 0 || prices[id] > 1000000) {
      throw new HttpError(400, 'Prices must be between $0 and $10,000, with no more than two decimal places.');
    }
  }
  if (prices['regulator-parts-low'] > prices['regulator-parts-high']) {
    throw new HttpError(400, 'The minimum parts price cannot exceed the maximum.');
  }
  return Object.fromEntries(ids.map(id => [id, prices[id]]));
}
export function validateSubmission(body) {
  if (!body || Object.keys(body).sort().join(',') !== 'prices,sha' || !/^[a-f0-9]{40}$/.test(body.sha)) {
    throw new HttpError(400, 'Invalid price update. Reload the editor and try again.');
  }
  return { sha: body.sha, prices: validatePrices(body.prices) };
}
