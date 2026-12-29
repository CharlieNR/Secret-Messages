/**
 * Reed-Solomon coding over GF(64).
 *
 * Every field element is six bits, the same as one chirp, so a misheard chirp
 * costs exactly one symbol of correction capacity. A block with P parity
 * symbols can repair E errors and S erasures whenever 2E + S <= P.
 */

const FIELD_SIZE = 64;
const ORDER = FIELD_SIZE - 1;
const PRIMITIVE_POLYNOMIAL = 0b1000011; // x^6 + x + 1

export const MAX_BLOCK_LENGTH = ORDER;

const EXP = new Uint8Array(ORDER * 2);
const LOG = new Uint8Array(FIELD_SIZE);
for (let i = 0, value = 1; i < ORDER; i++) {
  EXP[i] = value;
  EXP[i + ORDER] = value;
  LOG[value] = i;
  value <<= 1;
  if (value & FIELD_SIZE) value ^= PRIMITIVE_POLYNOMIAL;
}

const multiply = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);
const inverse = (a) => EXP[ORDER - LOG[a]];
/** alpha^n for any integer n, including negative ones. */
const alphaPower = (n) => EXP[((n % ORDER) + ORDER) % ORDER];

/** Polynomials below are arrays with the constant term first. */
function multiplyPolynomials(a, b) {
  const product = new Uint8Array(a.length + b.length - 1);
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) product[i + j] ^= multiply(a[i], b[j]);
  }
  return product;
}

function evaluate(polynomial, x) {
  let result = 0;
  for (let i = polynomial.length - 1; i >= 0; i--) result = multiply(result, x) ^ polynomial[i];
  return result;
}

const generatorCache = new Map();

/** Generator polynomial with roots alpha^0 ... alpha^(parity - 1). */
function generatorFor(parity) {
  let generator = generatorCache.get(parity);
  if (!generator) {
    generator = Uint8Array.of(1);
    for (let i = 0; i < parity; i++) {
      generator = multiplyPolynomials(generator, Uint8Array.of(alphaPower(i), 1));
    }
    generatorCache.set(parity, generator);
  }
  return generator;
}

/** Append `parity` check symbols to `data`. */
export function encodeBlock(data, parity) {
  if (data.length + parity > MAX_BLOCK_LENGTH) {
    throw new RangeError(`Block of ${data.length + parity} symbols exceeds ${MAX_BLOCK_LENGTH}`);
  }
  const generator = generatorFor(parity);
  const remainder = new Uint8Array(parity); // Highest-order coefficient first.
  for (const symbol of data) {
    const feedback = symbol ^ remainder[0];
    remainder.copyWithin(0, 1);
    remainder[parity - 1] = 0;
    for (let i = 0; i < parity; i++) {
      remainder[i] ^= multiply(feedback, generator[parity - 1 - i]);
    }
  }
  const block = new Uint8Array(data.length + parity);
  block.set(data);
  block.set(remainder, data.length);
  return block;
}

/** Returns the syndromes, or null when the block is already a valid codeword. */
function computeSyndromes(block, parity) {
  const syndromes = new Uint8Array(parity);
  let nonZero = false;
  for (let i = 0; i < parity; i++) {
    const root = alphaPower(i);
    let sum = 0;
    for (const symbol of block) sum = multiply(sum, root) ^ symbol;
    syndromes[i] = sum;
    nonZero ||= sum !== 0;
  }
  return nonZero ? syndromes : null;
}

/**
 * Berlekamp-Massey, seeded with the known erasure positions so the result
 * locates both the erasures and any additional errors.
 */
function findLocator(syndromes, erasureLocator, erasureCount) {
  const parity = syndromes.length;
  let locator = new Uint8Array(parity + 1);
  locator.set(erasureLocator);
  let previous = locator.slice();
  let degree = erasureCount;

  for (let step = erasureCount; step < parity; step++) {
    let discrepancy = 0;
    for (let i = 0; i <= step; i++) discrepancy ^= multiply(locator[i], syndromes[step - i]);

    previous.copyWithin(1, 0);
    previous[0] = 0;
    if (discrepancy === 0) continue;

    const updated = locator.slice();
    for (let i = 0; i <= parity; i++) updated[i] ^= multiply(discrepancy, previous[i]);
    if (2 * degree <= step + erasureCount) {
      degree = step + 1 + erasureCount - degree;
      const scale = inverse(discrepancy);
      previous = locator.map((coefficient) => multiply(coefficient, scale));
    }
    locator = updated;
  }
  return { locator, degree };
}

/**
 * Correct a received block.
 *
 * @param {Uint8Array} received  Data followed by parity.
 * @param {number} parity
 * @param {number[]} [erasures]  Indices whose values are suspected to be wrong.
 * @returns {Uint8Array|null}  The corrected block, or null if it is beyond repair.
 */
export function decodeBlock(received, parity, erasures = []) {
  if (erasures.length > parity) return null;
  const syndromes = computeSyndromes(received, parity);
  if (!syndromes) return received.slice();

  const length = received.length;
  let erasureLocator = Uint8Array.of(1);
  for (const index of erasures) {
    erasureLocator = multiplyPolynomials(
      erasureLocator,
      Uint8Array.of(1, alphaPower(length - 1 - index)),
    );
  }

  const { locator, degree } = findLocator(syndromes, erasureLocator, erasures.length);
  if (2 * (degree - erasures.length) + erasures.length > parity) return null;

  const errorIndices = [];
  for (let index = 0; index < length; index++) {
    if (evaluate(locator, alphaPower(-(length - 1 - index))) === 0) errorIndices.push(index);
  }
  if (errorIndices.length !== degree) return null;

  // Forney's algorithm: magnitudes from the evaluator S(x)L(x) mod x^parity.
  const evaluator = multiplyPolynomials(syndromes, locator).subarray(0, parity);
  const corrected = received.slice();
  for (const index of errorIndices) {
    const position = length - 1 - index;
    const rootInverse = alphaPower(-position);
    let derivative = 0;
    for (let i = 1; i < locator.length; i += 2) {
      derivative ^= multiply(locator[i], alphaPower(-position * (i - 1)));
    }
    if (derivative === 0) return null;
    const magnitude = multiply(
      alphaPower(position),
      multiply(evaluate(evaluator, rootInverse), inverse(derivative)),
    );
    corrected[index] ^= magnitude;
  }
  return computeSyndromes(corrected, parity) ? null : corrected;
}
