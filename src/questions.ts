// Tiny question constructors matching the TypeSafe System One wire shape.
//
// The provider SDK only exported these three one-line object builders; keeping
// them local removes the SDK's import cost and install footprint from the
// server's startup path while preserving its input validation and error text.

export function noul(instructions: unknown = null, criteria?: unknown) {
  return { type: "noul", instructions, criteria };
}

export function score(instructions: unknown, criteria: unknown) {
  if (!Array.isArray(criteria)) {
    throw new Error("Score criteria must be a list of descriptions indexed by score from zero, not a map.");
  }
  return { type: "score", instructions, criteria };
}

export function choice(instructions: unknown, criteria?: unknown) {
  if (Array.isArray(criteria)) {
    throw new Error("Choice criteria must be a map of labels to descriptions, not a list.");
  }
  return { type: "choice", instructions, criteria };
}
