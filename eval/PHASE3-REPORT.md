# Phase 3 evaluation — four-model battery (2026-12-15)

Run: `npm run eval:phase3` (3 repeats per model), generated `2026-12-14T19:38:16Z` (local 2026-12-15).
Transport: OpenRouter Decisions API (`/api/alpha/decisions`); no Jev/TypeSafe key used.
Raw output: `eval/results/phase3-latest.json` (local run artifact, gitignored).

## Models evaluated

All four models completed the full battery after `cloudflare` and `liquid` were enabled in the OpenRouter account's allowed-providers setting.

| Model | Requested slug | Resolved snapshot | Provider | Status |
|---|---|---|---|---|
| Jev 1.14 | `typesafe/jev-1.14` | `typesafe/jev-1.14-20261014` | TypeSafe | `verified` (baseline) |
| Clef 2 | `cloudflare/clef-2` | `cloudflare/clef-2-20261211` | Cloudflare | `available` |
| Drex v2.0 | `nace-ai/drex-v2.0` | `nace-ai/drex-v2.0-20261009` | DeepInfra | `available` |
| Liquid d1.3 Ultra | `liquid/d1.3-ultra` | `liquid/d1.3-ultra-20261130` | Liquid | promoted to `verified` after this run |

## Direct decision battery (80 items × 3 repeats = 240 judgments per model)

Three suites built from the tool prompt patterns: noul (40 × 3 = 120), choice/classify (24 × 3 = 72), score/rubric (16 × 3 = 48). Lower Brier, log loss, and MAE are better. Bold marks the best value in each row.

| Suite | Metric | Jev 1.14 | Clef 2 | Drex v2.0 | Liquid d1.3 Ultra |
|---|---|---|---|---|---|
| Noul (n=120) | Valid | 120/120 | 120/120 | 120/120 | 120/120 |
| | Accuracy | 97.5% (39/40) | **100%** (40/40) | 95.0% (38/40) | **100%** (40/40) |
| | Brier | 0.0107 | 0.0023 | 0.0448 | **0.0005** (22.7× lower than Jev) |
| | Log loss | 0.0475 | 0.0227 | 0.1767 | **0.0163** |
| Choice (n=72) | Valid | 72/72 | 72/72 | 72/72 | 72/72 |
| | Accuracy | **100%** (24/24) | **100%** (24/24) | 95.8% (23/24) | 95.8% (23/24) |
| | Brier | 0.0124 | **0.0041** | 0.0882 | 0.0291 |
| | Log loss | **0.0282** | 0.0296 | 0.1652 | 0.0576 |
| Score (n=48) | Valid | 48/48 | 48/48 | 48/48 | 48/48 |
| | Level accuracy | 87.5% (14/16) | 87.5% (14/16) | 87.5% (14/16) | **100%** (16/16) |
| | Ordinal MAE | 0.118 | 0.187 | 0.301 | **0.009** |
| | Brier | 0.1693 | 0.2238 | 0.2416 | **0.0012** (139× lower than Jev) |
| | Log loss | 0.2447 | 0.3494 | 0.4589 | **0.0164** |

| Overall | Jev 1.14 | Clef 2 | Drex v2.0 | Liquid d1.3 Ultra |
|---|---|---|---|---|
| Valid / invalid | 240/240 (0 failures) | 240/240 | 240/240 | 240/240 |
| Direct top-label accuracy (per repeat, 80 items) | 96.3% (77/80) | 97.5% (78/80) | 93.8% (75/80) | **98.8% (79/80)** |
| Cost, 3 repeats (240 judgments) | $0.001586 | $0.008282 | $0.001140 | **$0.001024** |
| Cost per 1,000 judgments | $0.00661 | $0.03451 (5.2× Jev) | $0.00475 | **$0.00427** (35% cheaper than Jev) |
| Latency mean / median / p90 (direct calls) | **506 / 447 / 486 ms** | 646 / 582 / 735 ms | 1,043 / 669 / 933 ms | 562 / 504 / 554 ms |

Stability across the 3 repeats:
- **Jev 1.14** is mildly stochastic (noul Brier 0.0089–0.0117, choice Brier 0.0117–0.0129, score Brier 0.1617–0.1740; accuracies unchanged).
- **Clef 2** is nearly deterministic (only tiny noul probability variation; other suites identical).
- **Drex v2.0** and **Liquid d1.3 Ultra** returned identical answers and scores in all three runs.

### Paired against Jev 1.14 (240 paired judgments)

Brier counts are "better / equal / worse for the candidate vs Jev". Per-item win counts and aggregate Brier can diverge when one model wins fewer items narrowly and the other wins larger errors; the aggregate proper scores above are the quality reading.

| Model | Overall top-label agreement | Noul agreement; Brier better/equal/worse | Choice agreement; Brier better/equal/worse | Score agreement; Brier better/equal/worse |
|---|---|---|---|---|
| Clef 2 | 98.75% (237/240) | 97.5% (117/120); 85/0/35 | 100% (72/72); 18/0/54 | 100% (48/48); 8/0/40 |
| Drex v2.0 | 92.5% (222/240) | 92.5% (111/120); 18/0/102 | 95.8% (69/72); 1/0/71 | 87.5% (42/48); 6/0/42 |
| Liquid d1.3 Ultra | 95.0% (228/240) | 97.5% (117/120); 97/0/23 | 95.8% (69/72); 12/0/60 | 87.5% (42/48); 26/0/22 |

## What separated the models

- **Jev 1.14's misses (same 3 items, 3/3 runs):**
  - `noul-evidence-dates`: "The release occurs more than one week after the beta build becomes available" — March 12 vs March 5 is exactly 7 days, gold false; Jev gave ~0.63–0.75 (true). Clef 2, Drex and Liquid got it false.
  - `score-math` candidate 1 ("90 km/h, which is 36 m/s", gold 1 — core value right, required m/s wrong): Jev scored ~1.87–1.92 (level 2). Clef 2 also missed it (1.9006); Liquid got it right.
  - `score-math` candidate 2 ("90 km/h and 25 m/s", gold 2): Jev scored ~1.16–1.25 (level 1); Clef 2 scored 1.108 (level 1); Liquid got it right.
- **Clef 2's misses:** only those two `score-math` candidates. It was perfect on noul and choice (100% accuracy, lowest noul/choice Brier) but its score calibration/MAE (0.2238 / 0.187) is worse than Jev's (0.1693 / 0.118).
- **Liquid d1.3 Ultra's only miss:** `classify-bug-severity` item i4 ("Search returns no results for the word 'test' even though a project named 'test' exists, and the project cannot be renamed", gold major — limited scope, not a release/core-workflow blocker). Liquid chose `blocker` at 54.4% vs `major` 39.4%; Jev, Clef 2 and Drex chose `major`. This is a borderline severity judgment, worth revisiting in a larger fixture set.
- **Drex v2.0's misses (same 5 items, 3/3 runs):** `noul-evidence-build` p0 "Build #41 took 50 minutes" (said false); `noul-language` p0 "'strawberry' has exactly three letter r's" (said false); `classify-code-output` i5 `print([1, 2, 3][2] - 1)` prints 2 (chose 1); `score-math` c2; `score-code-explain` c2 (rated a wrong-output explanation level 1 instead of 0).

## MCP end-to-end (compiled server, 5 tools × 3 runs = 15 tool calls / 51 checks per model)

| Tool | Jev 1.14 | Clef 2 | Drex v2.0 | Liquid d1.3 Ultra | Mean ms (Jev / Clef / Drex / Liquid) |
|---|---|---|---|---|---|
| `jev_noul` | 12/12 | 12/12 | 12/12 | 12/12 | 2,898 / 2,965 / 3,016 / 2,891 (cold start) |
| `jev_verify` | 12/12 | 12/12 | 12/12 | 12/12 | 464 / 686 / 636 / 639 |
| `jev_classify` | 18/18 | 18/18 | 18/18 | 18/18 | 496 / 538 / 647 / 523 |
| `jev_decide` | 3/3 | 3/3 | 3/3 | 3/3 | 463 / 565 / 723 / 517 |
| `jev_extract` | 6/6 | 6/6 | 6/6 | 6/6 | 540 / 645 / 692 / 564 |
| **Total** | **51/51** | **51/51** | **51/51** | **51/51** | mean 972 / 1,080 / 1,143 / 1,027; median 500 / 596 / 666 / 550 |

- All four models: **0 tool errors, 0 invalid responses** across all 15 tool runs each.
- In the previous battery, Jev 1.14 scored 49/51 because it called one contradicted claim `unsupported` in 2/3 runs; in this run it got that claim right all 3 times (stochastic). The e2e fixtures are small and easy, so this suite is mainly a contract/reliability check.
- Model status shown by the server at run time: Jev 1.14 `verified`; Clef 2, Drex v2.0 and Liquid d1.3 Ultra `available`. Liquid was promoted to `verified` in `src/models.ts` after this run.

## Verdict

- **Liquid d1.3 Ultra beats Jev 1.14 on this battery and is the recommended replacement.** It has the best direct top-label accuracy (98.8% vs 96.3%), dramatically better noul and score calibration (noul Brier 0.0005 vs 0.0107; score Brier 0.0012 vs 0.1693; score MAE 0.009 vs 0.118), is 35% cheaper per judgment ($0.00427 vs $0.00661), and ties the MCP e2e at 51/51. Its only quality loss is one choice item (95.8% vs Jev 100%, Brier 0.0291 vs 0.0124); latency is about 10–13% slower at the median.
- **Drex v2.0 is now dominated** by Liquid d1.3 Ultra on quality, cost, and latency in this run; it is not a better choice than Jev either.
- **Clef 2 is a mixed specialist:** perfect noul/choice accuracy and the best choice Brier, but worse score calibration than Jev and 5.2× Jev's cost, about 30% slower median direct latency. Keep it `available`; use only if predicate/classification accuracy is worth the cost.
- **Jev 1.14** remains tied for best choice accuracy and has better score calibration than Clef 2/Drex, but it is no longer the best overall option.

To use Liquid d1.3 Ultra now: set `JEV_MCP_MODEL=liquid/d1.3-ultra` (with `JEV_PROVIDER=openrouter` and `OPENROUTER_API_KEY`). The default model is still Jev pending an explicit decision.

## Caveats

- The 80-item synthetic fixture set × 3 repeats is a directional screening battery, not a full benchmark; sampling uncertainty is several percentage points. Liquid's single miss is a borderline severity call, so confirm on a larger/real workload before making it the silent default.
- Cost is OpenRouter's reported `usage.cost` at run time (prompt-token dominated; completion cost was $0 for all four models). Latency is from one machine/network path and is noisy; the first MCP call per server process includes cold-start time.
- The direct suite batches questions like the tools do and sends identical prompts to all models; Jev-format requests were used on OpenRouter for all models.
- The MCP runner forwards `NODE_OPTIONS` (here `--use-system-ca`) and CA variables to the child server; without that this machine saw intermittent HTTPS `fetch failed` errors from the child process. The final run had zero.

## Addendum — Gemini Decision Latest (2026-12-16)

OpenRouter added `~google/gemini-decision-latest` (the latest alias currently resolves to `google/gemini-decision-2-20261215`). It was run through the same Phase 3 battery with 3 repeats. OpenRouter's default first-party key returned `403 The request is prohibited due to a violation of provider Terms Of Service`; rotating to a new OpenRouter key resolved the 403 and all runs below succeeded.

| Model | Direct top-label accuracy | Noul Brier | Choice accuracy / Brier | Score accuracy / MAE / Brier | Cost / 1k judgments | Direct median | MCP e2e | Status |
|---|---:|---:|---|---|---:|---:|---:|---|
| Liquid d1.3 Ultra (Dec 15 clean run) | 98.8% | 0.0005 | 96.7% / 0.0291 | 100% / 0.009 / 0.0012 | $0.00427 | 504 ms | 51/51 | verified |
| **Gemini Decision Latest (Dec 16)** | **100%** | 0.0019 | **100% / 0.0072** | **100% / 0.023 / 0.0026** | $0.01137 | 480 ms | **51/51** | **verified** |
| Jev 1.14 (Dec 15 clean run) | 96.3% | 0.0107 | 100% / 0.0124 | 87.5% / 0.118 / 0.1693 | $0.00661 | 447 ms | 51/51 | verified baseline |
| Clef 2 (Dec 15 clean run) | 97.5% | 0.0023 | 100% / 0.0041 | 87.5% / 0.187 / 0.2238 | $0.03451 | 582 ms | 51/51 | available |

- **Gemini Decision Latest:** 240/240 valid; noul 120/120 (accuracy 1.0, Brier 0.001855, log loss 0.014107); choice 72/72 (accuracy 1.0, Brier 0.007178, log loss 0.034081); score 48/48 (accuracy 1.0, MAE 0.023183, Brier 0.002568, log loss 0.031673); total cost $0.002728; mean latency 636.8 ms, median 480 ms, p90 829.8 ms. MCP e2e: 51/51, 0 errors, 0 invalid, mean 923.9 ms. OpenRouter reported providers `Google` and `Google AI Studio`.
- **Cost tradeoff:** Gemini is ~2.8x Liquid's cost per judgment (still cheap in absolute terms, ~$0.011 per 1,000 judgments) and has a slower p90 latency. Liquid keeps better noul/score calibration and the lower price, so it remains the local runtime default.
- **Dec 16 full re-run notes:** Drex v2.0 returned `404 No endpoints found for nace-ai/drex-v2.0` on all 48 direct calls and all 15 MCP tool runs (delisted/unavailable at run time). Liquid had 3 transient `fetch failed` direct calls in one repeat (network/HTTPS, not invalid responses); its clean runs matched the Dec 15 figures. Jev 1.14 and Clef 2 were clean again; Jev's noul Brier drifted to 0.0123 and MCP to 50/51.

