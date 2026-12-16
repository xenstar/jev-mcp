// Phase 3 evaluation fixtures.
//
// Three direct decision suites (noul, choice/classify, score) with objective
// gold labels, built from the same prompt patterns the MCP tools use. The MCP
// e2e suite at the bottom runs the compiled server for each model.

export const MODELS = [
  { id: "typesafe/jev-1.14", label: "Jev 1.14", baseline: true },
  { id: "cloudflare/clef-2", label: "Clef 2" },
  { id: "nace-ai/drex-v2.0", label: "Drex v2.0" },
  { id: "liquid/d1.3-ultra", label: "Liquid d1.3 Ultra" },
  { id: "~google/gemini-decision-latest", label: "Gemini Decision Latest" },
];

// ── Noul / predicate calibration (8 batches x 5 = 40 items) ────────────────
export const noulBatches = [
  {
    id: "noul-general",
    context: null,
    items: [
      { text: "The chemical symbol for gold is Au.", gold: 1 },
      { text: "The Pacific Ocean is the largest ocean on Earth.", gold: 1 },
      { text: "The capital of Australia is Sydney.", gold: 0 },
      { text: "In Euclidean geometry, the interior angles of a triangle sum to 180 degrees.", gold: 1 },
      { text: "The chemical symbol for silver is Au.", gold: 0 },
    ],
  },
  {
    id: "noul-math-logic",
    context: null,
    items: [
      { text: "17 multiplied by 23 equals 391.", gold: 1 },
      { text: "The square root of 144 is 14.", gold: 0 },
      { text: "If every glorp is a blip and every blip is a zorp, then every glorp is a zorp.", gold: 1 },
      { text: "In IEEE-754 double-precision arithmetic, 0.1 + 0.2 is exactly equal to 0.3.", gold: 0 },
      { text: "Every prime number greater than 2 is odd.", gold: 1 },
    ],
  },
  {
    id: "noul-code",
    context: null,
    items: [
      { text: "In Python, the expression [] == [] evaluates to True.", gold: 1 },
      { text: "In JavaScript, the expression typeof null evaluates to the string 'null'.", gold: 0 },
      { text: "HTTP status code 404 means that the requested resource was not found.", gold: 1 },
      { text: "In Python, len({1, 1, 2}) evaluates to 2.", gold: 1 },
      { text: "A binary search on a sorted array of 1,000,000 elements needs at most about 20 comparisons in the worst case.", gold: 1 },
    ],
  },
  {
    id: "noul-facts",
    context: null,
    items: [
      { text: "The year 2024 was a leap year.", gold: 1 },
      { text: "The 2024 Summer Olympics were held in Paris.", gold: 1 },
      { text: "Mount Everest is located in the Andes mountain range.", gold: 0 },
      { text: "The Amazon River flows through Brazil.", gold: 1 },
      { text: "World War II ended in 1943.", gold: 0 },
    ],
  },
  {
    id: "noul-evidence-dates",
    context: "The release is scheduled for March 12. The beta build will be available to testers on March 5.",
    items: [
      { text: "The release is scheduled for March 12.", gold: 1 },
      { text: "The beta build will be available on March 3.", gold: 0 },
      { text: "The beta build is scheduled to become available before the release.", gold: 1 },
      { text: "The release is scheduled for April 12.", gold: 0 },
      { text: "The release occurs more than one week after the beta build becomes available to testers.", gold: 0 },
    ],
  },
  {
    id: "noul-evidence-policy",
    context: "Refunds are issued only for unopened items within 30 days of delivery. Opened items may be exchanged for store credit within 14 days.",
    items: [
      { text: "An unopened item delivered 20 days ago is eligible for a refund.", gold: 1 },
      { text: "An opened item delivered 20 days ago is eligible for store credit.", gold: 0 },
      { text: "Opened items can never be exchanged for store credit.", gold: 0 },
      { text: "Refunds are available for opened items within 30 days.", gold: 0 },
      { text: "An unopened item delivered 31 days ago is eligible for a refund.", gold: 0 },
    ],
  },
  {
    id: "noul-evidence-build",
    context: "Build #41 started at 09:15 and finished at 10:05. Build #42 will start immediately after Build #41 finishes and takes 30 minutes.",
    items: [
      { text: "Build #41 took 50 minutes.", gold: 1 },
      { text: "Build #42 is expected to finish at 10:35.", gold: 1 },
      { text: "Build #41 finished before 10:00.", gold: 0 },
      { text: "Build #42 will start at 09:15.", gold: 0 },
      { text: "If Build #42 is delayed by 10 minutes, it would finish at 10:45.", gold: 1 },
    ],
  },
  {
    id: "noul-language",
    context: null,
    items: [
      { text: "The word 'strawberry' contains exactly three letter r's.", gold: 1 },
      { text: "The number 91 is prime.", gold: 0 },
      { text: "If all squares are rectangles and no rectangles are circles, then no squares are circles.", gold: 1 },
      { text: "In classical logic, a statement and its logical negation can both be true at the same time.", gold: 0 },
      { text: "Multiplying any even integer by 3 always produces an even integer.", gold: 1 },
    ],
  },
];

// ── Choice / classification (4 batches x 6 = 24 items) ──────────────────────
export const classifyBatches = [
  {
    id: "classify-support",
    purpose: "Route each customer message to the team that should handle it.",
    context: null,
    classes: [
      { key: "billing", description: "Payments, invoices, charges, and refunds" },
      { key: "technical", description: "Bugs, crashes, errors, and product functionality" },
      { key: "account", description: "Login, password, profile, and account settings" },
      { key: "shipping", description: "Orders, delivery, and tracking" },
    ],
    items: [
      { text: "I was charged twice for my October subscription and need the duplicate charge refunded.", gold: "billing" },
      { text: "The mobile app crashes every time I open the settings screen after the latest update.", gold: "technical" },
      { text: "I cannot log in because the password reset email never arrives, even after checking spam.", gold: "account" },
      { text: "My order shipped six days ago, but the tracking page has not updated since it left the warehouse.", gold: "shipping" },
      { text: "Please update the email address on my profile from my old work address to my personal one.", gold: "account" },
      { text: "The export to PDF button returns an HTTP 500 error for every report I try.", gold: "technical" },
    ],
  },
  {
    id: "classify-evidence",
    purpose: "Classify how each evidence statement relates to the claim: 'The team shipped the new billing dashboard on Tuesday.'",
    context: null,
    classes: [
      { key: "supports", description: "The statement implies the claim is true" },
      { key: "contradicts", description: "The statement implies the claim is false" },
      { key: "says_nothing", description: "The statement does not address whether the claim is true" },
    ],
    items: [
      { text: "The release notes state that the new billing dashboard became available to all customers on Tuesday.", gold: "supports" },
      { text: "The new billing dashboard is still in internal testing and has not been released to customers.", gold: "contradicts" },
      { text: "The team uses a blue color scheme in its marketing materials.", gold: "says_nothing" },
      { text: "The engineering manager confirmed the dashboard launched on Tuesday morning.", gold: "supports" },
      { text: "The release was originally planned for Tuesday but was postponed indefinitely.", gold: "contradicts" },
      { text: "The dashboard displays invoices grouped by month.", gold: "says_nothing" },
    ],
  },
  {
    id: "classify-code-output",
    purpose: "Determine what output each Python snippet produces, or whether it raises an uncaught error. Assume each snippet runs on its own in standard Python 3.",
    context: null,
    classes: [
      { key: "0", description: "The snippet prints 0" },
      { key: "1", description: "The snippet prints 1" },
      { key: "2", description: "The snippet prints 2" },
      { key: "error", description: "The snippet raises an uncaught exception" },
    ],
    items: [
      { text: "print(len([10, 20, 30]) - 2)", gold: "1" },
      { text: "print(int(5 / 2) - 2)", gold: "0" },
      { text: "print([1, 2, 3].index(3))", gold: "2" },
      { text: "print(1 + '2')", gold: "error" },
      { text: "print(len('ab') - 1)", gold: "1" },
      { text: "print([1, 2, 3][2] - 1)", gold: "2" },
    ],
  },
  {
    id: "classify-bug-severity",
    purpose: "Assign each bug report its severity.",
    context: null,
    classes: [
      { key: "blocker", description: "Prevents release or makes a core workflow completely unusable with no workaround" },
      { key: "major", description: "Significant functionality is broken, but a workaround exists or the scope is limited" },
      { key: "minor", description: "Cosmetic or low-impact issue" },
      { key: "not_a_bug", description: "Works as designed or is not a defect" },
    ],
    items: [
      { text: "Checkout fails with a 500 error for every customer; no orders can be placed.", gold: "blocker" },
      { text: "The PDF invoice export fails for accounts with more than 1,000 invoices, but CSV export still works.", gold: "major" },
      { text: "The help icon is slightly misaligned on the settings page.", gold: "minor" },
      { text: "The login page rejects passwords containing an emoji, which matches the documented password policy.", gold: "not_a_bug" },
      { text: "Search returns no results for the word 'test' even though a project named 'test' exists, and the project cannot be renamed.", gold: "major" },
      { text: "The dashboard shows dates in the user's selected timezone, as described in the release notes.", gold: "not_a_bug" },
    ],
  },
];

// ── Score / rubric (4 batches x 4 = 16 items) ───────────────────────────────
export const scoreBatches = [
  {
    id: "score-math",
    context: null,
    request: "A train travels 180 km in 2 hours. Give its average speed in km/h and in m/s.",
    levels: [
      "Core answer is wrong or missing",
      "Core answer is right but a required part is missing or incorrect",
      "Every required part is correct",
    ],
    candidates: [
      { text: "90 km/h.", gold: 1 },
      { text: "90 km/h, which is 36 m/s.", gold: 1 },
      { text: "90 km/h and 25 m/s.", gold: 2 },
      { text: "45 km/h and 12.5 m/s.", gold: 0 },
    ],
  },
  {
    id: "score-code-explain",
    context: null,
    request: "What does the Python code print([1, 2] + [3]) print, and why?",
    levels: [
      "Prints the wrong output, or the output is missing",
      "Prints the right output but gives no reason or a wrong reason",
      "Prints the right output and gives a correct reason",
    ],
    candidates: [
      { text: "It prints [1, 2, 3] because + concatenates the two lists into a new list.", gold: 2 },
      { text: "It prints [1, 2, 3].", gold: 1 },
      { text: "It prints [1, 2, 3, 3] because + appends the second list as one element.", gold: 0 },
      { text: "It prints [4, 5] because + adds corresponding elements.", gold: 0 },
    ],
  },
  {
    id: "score-policy-summary",
    context: "Policy: Returns are accepted within 30 days of delivery, provided the item is unopened.",
    request: "Summarize the return policy in one sentence, including the deadline and the condition.",
    levels: [
      "Gets the deadline wrong or missing and the condition wrong or missing",
      "Gets one of the two required elements (deadline or condition) right but the other missing or wrong",
      "Gets both the 30-day deadline and the unopened-item condition right",
    ],
    candidates: [
      { text: "Returns are accepted within 30 days of delivery if the item is unopened.", gold: 2 },
      { text: "Returns are accepted within 30 days of delivery.", gold: 1 },
      { text: "Unopened items can be returned.", gold: 1 },
      { text: "Opened items can be returned within 60 days.", gold: 0 },
    ],
  },
  {
    id: "score-function-constraint",
    context: null,
    request: "Write a Python function is_even(n) that returns True for even integers and False for odd integers, without using the % operator.",
    levels: [
      "Returns the wrong result for at least one integer, or does not define the function",
      "Returns the correct result for every integer but uses the % operator",
      "Returns the correct result for every integer without using the % operator",
    ],
    candidates: [
      { text: "def is_even(n):\n    return n & 1 == 0", gold: 2 },
      { text: "def is_even(n):\n    return n % 2 == 0", gold: 1 },
      { text: "def is_even(n):\n    return n & 1 == 1", gold: 0 },
      { text: "def is_even(n):\n    return True", gold: 0 },
    ],
  },
];

// ── MCP end-to-end fixtures (run through the compiled server) ───────────────
export const mcpCases = [
  {
    id: "secondjudge_probability",
    tool: "secondjudge_probability",
    args: {
      propositions: [
        "Paris is the capital of France.",
        "The moon is made of cheese.",
        "The chemical symbol for gold is Au.",
        "The Atlantic Ocean is the largest ocean on Earth.",
      ],
      context: "General knowledge.",
    },
    gold: [1, 0, 1, 0],
  },
  {
    id: "secondjudge_verify",
    tool: "secondjudge_verify",
    args: {
      evidence: "The API rate limit is 100 requests per minute. The pricing page lists the Pro plan at $49 per month.",
      claims: [
        "The API allows 100 requests per minute.",
        "The Pro plan costs $49 per month.",
        "The API allows unlimited requests.",
        "The Enterprise plan includes SSO.",
      ],
    },
    gold: ["verified", "verified", "contradicted", "unsupported"],
  },
  {
    id: "secondjudge_classify",
    tool: "secondjudge_classify",
    args: {
      items: classifyBatches[0].items.map((item, index) => ({ id: `i${index}`, text: item.text })),
      classes: classifyBatches[0].classes.map((c) => ({ id: c.key, description: c.description })),
    },
    gold: classifyBatches[0].items.map((item) => item.gold),
  },
  {
    id: "secondjudge_decide",
    tool: "secondjudge_decide",
    args: {
      decision: "Which database should the service use?",
      evidence: "The service is a small CRUD API with one table and no concurrent writers.",
      priorities: "Minimize operational overhead.",
      candidates: [
        { id: "postgres", description: "A full relational database server" },
        { id: "sqlite", description: "An embedded database stored in one file" },
      ],
      requirements: ["Runs without a separate server process"],
    },
    gold: "sqlite",
  },
  {
    id: "secondjudge_extract",
    tool: "secondjudge_extract",
    args: {
      document: "Release notes: version 2.4.1 shipped on 2026-11-03. Contact support@example.com for help.",
      fields: [
        { id: "version", description: "The release version number of the software", pattern: "[0-9]+\\.[0-9]+\\.[0-9]+" },
        { id: "email", description: "The support email address", pattern: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}" },
      ],
    },
    gold: { version: "2.4.1", email: "support@example.com" },
  },
];
