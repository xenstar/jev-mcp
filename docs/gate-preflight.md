# Gate preflight helper

`scripts/gate-preflight.mjs` builds a `secondjudge_gate` packet from **real command output** instead of hand-written summaries. It prevents two evidence failures seen in practice:

1. A claim saying "6 new tests" when the command output and test file show 5.
2. Emoji such as `🧑‍⚖️` and `✅` turning into `?` when evidence is copied through a Windows console.

The helper runs each declared command, extracts values with regexes, checks expected values and exit codes, and **writes nothing** if any check fails. It emits one claim per check, raw command evidence, an optional diff, and optional test output aggregation.

## Usage

```powershell
node scripts/gate-preflight.mjs gate-spec.json --out gate-packet.json
```

Run from the repository root. The command exits `0` and writes the packet only when every command exits as expected and every `expect` value matches the extracted output. On failure it exits `1` with an ASCII-safe error and does not write `gate-packet.json`.

## Spec

```json
{
  "request": "Fix OpenCode completion gate plugin (JM-71)",
  "diff": ["git", "diff", "origin/main...HEAD"],
  "claims": [
    {
      "id": "new-tests",
      "claim": "Running the OpenCode gate test file reports tests {tests}, pass {pass}, fail {fail}.",
      "command": ["node", "--test", "test/opencode-gate.test.mjs"],
      "extract": {
        "tests": "^.*tests (\\d+)$",
        "pass": "^.*pass (\\d+)$",
        "fail": "^.*fail (\\d+)$"
      },
      "expect": { "tests": 5, "pass": 5, "fail": 0 },
      "expectExit": 0
    }
  ],
  "files": [
    {
      "id": "plugin-utf8",
      "path": "examples/opencode-gate/secondjudge-gate.js",
      "contains": ["🧑‍⚖️", "✅"],
      "claim": "File {path} is valid UTF-8 and contains the receipt emoji without U+FFFD."
    }
  ],
  "tests": ["new-tests"],
  "evidence": [
    { "id": "note", "text": "Any extra evidence text." }
  ]
}
```

### Top-level fields

| Field | Required | Meaning |
| --- | --- | --- |
| `request` | yes | Non-empty description of the work being gated. |
| `claims` | one of `claims` or a file `claim` | One entry per claim. Each entry runs a command and renders `{name}` placeholders from `extract` plus `{exitCode}`. |
| `files` | no | File checks. Each file must be valid UTF-8 and must not contain U+FFFD. `contains` and `notContains` are literal substring checks. Add `claim` to produce a claim with `{path}`. |
| `evidence` | no | Extra raw evidence: either `text` or a `command` (with optional `expectExit`). |
| `diff` | no | A command string/array, or `{ "command": ..., "expectExit": 0 }`, whose output becomes `packet.diff` and the `diff` evidence item. Empty diff output is rejected. |
| `tests` | no | Array of claim/evidence ids whose evidence texts are aggregated into `packet.tests`. |

### Claim entry fields

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Unique id across claims, files, evidence, and `diff`. Also the evidence item id. |
| `claim` | yes | One assertion. Use `{tests}`, `{pass}`, etc. for extracted values and `{exitCode}` for the command exit code. Do not bundle unrelated facts. |
| `command` | yes | A shell command string or an argv array such as `["node", "--test", "test/gate-preflight.test.mjs"]`. Arrays avoid shell quoting and encoding surprises. |
| `extract` | no | Map of placeholder name to regex string. The first capture group (or the whole match) is used. |
| `expect` | no | Map of extracted name to expected string/number. A mismatch aborts before writing the packet. |
| `expectExit` | no | Integer or integer array of accepted exit codes. Default is `0`. |

## Unicode and emoji handling

- **Keep emoji in source and docs.** The helper never asks you to remove emoji; it changes how evidence is transported.
- Command output is captured directly from the child process as UTF-8, not by copying through a PowerShell console.
- The output packet is serialized with non-ASCII characters escaped as `\uXXXX`. The file on disk is pure ASCII, so it survives any console or copy step. Parsing it with `JSON.parse` (or `Bun.file(...).json()`) restores the real emoji in the in-memory packet passed to `secondjudge_gate`.
- File checks use a fatal UTF-8 decoder and reject U+FFFD replacement characters. Required strings such as `🧑‍⚖️` and `✅` are checked against the real decoded file content.

## Feeding the packet to the gate

Load the packet as JSON and pass its fields unchanged. Do not retype counts or emoji from a terminal:

```js
const packet = await Bun.file("gate-packet.json").json();
const result = await secondjudge_gate({
  request: packet.request,
  diff: packet.diff,
  claims: packet.claims,
  evidence: packet.evidence,
  tests: packet.tests,
});
```

The helper validates that your declared expectations match the real command outputs; it does not call the gate itself and does not replace review of the resulting packet. Its tests live in `test/gate-preflight.test.mjs` and run as part of `npm test`.
