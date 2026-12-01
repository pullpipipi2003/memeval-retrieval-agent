# memeval Retrieval System

Offline, deterministic memory retrieval system for the `memeval` harness (`program/v1`).

## How it works

Implemented in `main.ts` using only Node.js 22 built-in modules:

1. **Eligibility filtering**: Enforces PrecisionMemBench / `memeval` gold rules (`owner == request.user`, active `epistemic_status`, non-`superseded_by`, non-`resolved_at`, not `open_question`, not `pinned`, scope intersection excluding `user:universal`, blank-query and `maxBeliefs` handling).
2. **Supersession chain resolution**: Follows `superseded_by` chains to terminal active eligible successors and propagates match score from superseded beliefs when the active successor is eligible.
3. **Alias, fuzzy, and semantic scoring**: Weights `canonical_name`, whole `aliases` phrases, single-word aliases, and IDF-weighted content tokens; handles typos via double-letter normalization and length-gated Damerau-Levenshtein (`d <= 1`, no digit mismatches) while rejecting counter-signals; includes semantic concept bridging for conversational memories.
4. **Ineligible-dominance suppression & relation expansion**: Suppresses weak incidental content mentions when an in-domain ineligible belief is the primary anchor, and expands `participants` relations among eligible beliefs up to `top_k`.

## Run locally

```sh
MAKEFUN_INPUT_DIR=/path/to/input MAKEFUN_OUTPUT_DIR=/path/to/output node main.ts
```
