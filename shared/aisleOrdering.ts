const ALL_DIGITS = /^\d+$/;

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareNumericAisles(left: string, right: string): number {
  const normalizedLeft = left.replace(/^0+(?=\d)/, "");
  const normalizedRight = right.replace(/^0+(?=\d)/, "");

  if (normalizedLeft.length !== normalizedRight.length) {
    return normalizedLeft.length - normalizedRight.length;
  }
  const numericOrder = compareStrings(normalizedLeft, normalizedRight);
  return numericOrder || compareStrings(left, right);
}

/**
 * Sorts empty aisle values first, then all-digit aisle values numerically,
 * followed by distinct text values in deterministic case-insensitive order.
 * Exact strings remain distinct and provide a stable tie-break.
 */
export function compareAisleOrder(left: string, right: string): number {
  if (left === right) return 0;
  if (!left) return -1;
  if (!right) return 1;

  const leftIsNumeric = ALL_DIGITS.test(left);
  const rightIsNumeric = ALL_DIGITS.test(right);

  if (leftIsNumeric && rightIsNumeric) {
    return compareNumericAisles(left, right);
  }
  if (leftIsNumeric !== rightIsNumeric) {
    return leftIsNumeric ? -1 : 1;
  }

  return compareStrings(left.toLowerCase(), right.toLowerCase())
    || compareStrings(left, right);
}
