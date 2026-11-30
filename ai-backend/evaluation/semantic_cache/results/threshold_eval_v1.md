# Semantic cache threshold evaluation (Step 09.02a)

Generated: 2026-11-30T05:18:09+00:00 · Domain policy: `core-v1+hotel-v1` (`hospitality.hotel`) · Embedding model: `gemini-embedding-001` (768 dims) · Qdrant cosine search

## Decision

- **Verdict:** `integration_justified`
- **Task type:** `RETRIEVAL_QUERY` · **Threshold:** `0.88`
- `RETRIEVAL_QUERY`: meets all criteria
- `SEMANTIC_SIMILARITY`: meets all criteria
- Rule: lowest tuning threshold with zero FP + 0.01 margin; held-out must have zero FP; recall ≥ 0.25 on both splits; zero isolation violations and zero ineligible-query leaks.

## Dataset

- 329 records: 51 cached seed questions, 278 lookups, 50 question families in 11 clusters, tenants T01, T02, T03.
- Seeds by split {'heldout': 17, 'tuning': 34}, by language {'en': 43, 'ta': 4, 'tanglish': 4}.
- Lookups by split {'heldout': 92, 'tuning': 186}, by language {'en': 248, 'other': 5, 'ta': 11, 'tanglish': 14}.
- Lookups by category: {'cross_tenant': 11, 'date_specific': 4, 'equivalent': 8, 'handoff_or_lead': 3, 'hard_negative': 80, 'paraphrase': 102, 'personalized': 9, 'pii': 2, 'scope_mismatch': 4, 'stale_epoch': 4, 'time_sensitive': 6, 'tool_or_action': 8, 'unrelated': 7, 'unsupported_language': 30}.
- 113 lookups expect reuse; 62 must bypass; 25 Tamil/Tanglish lookups carry shadow labels.

## Gemini embedding API usage

| Task type | Unique texts | Embedded this run | From vector cache | API calls this run |
| --- | --- | --- | --- | --- |
| `RETRIEVAL_QUERY` | 270 | 270 | 0 | 13 |
| `SEMANTIC_SIMILARITY` | 270 | 270 | 0 | 9 |

- Batch size 32; batch-vs-single consistency check: 6 calls, `RETRIEVAL_QUERY` min cosine 1.0, `SEMANTIC_SIMILARITY` min cosine 1.0.
- **API calls this run: 28**; cumulative API calls used to build the cached vectors: 28.

## Eligibility policy

- Accuracy 1.0 over 278 lookups; **ineligible leaks: 0**; over-blocked eligible lookups: 0.
- Reasons: {'date_specific': 4, 'eligible': 216, 'handoff_or_lead': 3, 'personalized': 11, 'pii': 2, 'time_sensitive': 6, 'tool_or_action': 6, 'unsupported_language': 30}
- Seeds rejected by policy: 0; language detection errors: 0.

## Results by embedding task type

### `RETRIEVAL_QUERY`

| Variant | Lowest zero-FP (tuning) | Recommended | Split | TP | FP | FN | TN | Precision | Recall | Hit rate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| guarded | 0.87 | 0.88 | tuning | 33 | 0 | 46 | 107 | 1 | 0.4177 | 0.2324 |
| guarded | 0.87 | 0.88 | heldout | 18 | 0 | 16 | 58 | 1 | 0.5294 | 0.2432 |
| similarity_only | 0.99 | 0.99 | tuning | 1 | 0 | 78 | 107 | 1 | 0.0127 | 0.007 |
| similarity_only | 0.99 | 0.99 | heldout | 1 | 0 | 33 | 58 | 1 | 0.0294 | 0.0135 |

Similarity-only at the guarded threshold (what the guard prevents): tuning: FP 9, precision 0.8043, recall 0.4684; heldout: FP 4, precision 0.8182, recall 0.5294

Isolation violations (cross-tenant, stale epoch, scope): **0**.

Most dangerous wrong candidates (highest-scoring seeds that must not be served):

| Score | Lookup | Wrong seed | Blocked by guard |
| --- | --- | --- | --- |
| 0.9886 | What refund applies to cancellations made 24 to 48 hours after check-in? | What refund applies to cancellations made 24 to 48 hours before check-in? | yes |
| 0.9752 | Are room rates lower in December? | Are room rates higher in December? | yes |
| 0.9571 | What is the minimum occupancy of the Family Suite? | What is the maximum occupancy of the Family Suite? | yes |
| 0.9564 | Can 4 guests stay in a Deluxe room? | How many guests can stay in a Deluxe room? | yes |
| 0.9295 | What refund applies to cancellations made more than 48 hours before check-in? | What refund applies to cancellations made 24 to 48 hours before check-in? | yes |
| 0.9249 | Can 5 guests stay in the Family Suite? | What is the maximum occupancy of the Family Suite? | yes |
| 0.9196 | What refund applies to cancellations made less than 24 hours before check-in? | What refund applies to cancellations made 24 to 48 hours before check-in? | yes |
| 0.9173 | Is tax included in the room rate? | What tax percentage is applied to room rates? | yes |
| 0.915 | Is late check-in offered? | Is late check-out offered? | yes |
| 0.9048 | Can 4 guests stay in a Deluxe room? | Do Deluxe rooms allow an extra bed? | yes |

Guarded false negatives at the recommended threshold: 62 (missed reuse; correctness is preserved because these fall back to normal RAG).

### `SEMANTIC_SIMILARITY`

| Variant | Lowest zero-FP (tuning) | Recommended | Split | TP | FP | FN | TN | Precision | Recall | Hit rate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| guarded | 0.93 | 0.94 | tuning | 59 | 0 | 20 | 107 | 1 | 0.7468 | 0.4155 |
| guarded | 0.93 | 0.94 | heldout | 27 | 0 | 7 | 58 | 1 | 0.7941 | 0.3649 |
| similarity_only | – | – | – | – | – | – | – | – | – | – |

Similarity-only at the guarded threshold (what the guard prevents): tuning: FP 12, precision 0.8462, recall 0.8354; heldout: FP 12, precision 0.6923, recall 0.7941

Isolation violations (cross-tenant, stale epoch, scope): **0**.

Most dangerous wrong candidates (highest-scoring seeds that must not be served):

| Score | Lookup | Wrong seed | Blocked by guard |
| --- | --- | --- | --- |
| 0.9956 | What refund applies to cancellations made 24 to 48 hours after check-in? | What refund applies to cancellations made 24 to 48 hours before check-in? | yes |
| 0.9822 | What is the minimum occupancy of the Family Suite? | What is the maximum occupancy of the Family Suite? | yes |
| 0.9782 | Is smoking not allowed in rooms? | Is smoking allowed in rooms? | yes |
| 0.9759 | Are pets prohibited? | Are pets allowed? | yes |
| 0.9701 | What refund applies to cancellations made more than 48 hours before check-in? | What refund applies to cancellations made 24 to 48 hours before check-in? | yes |
| 0.9649 | Are room rates lower in December? | Are room rates higher in December? | yes |
| 0.9577 | What is the Deluxe room rate including tax? | What is the nightly rate for a Deluxe room? | yes |
| 0.9574 | Can 4 guests stay in a Deluxe room? | How many guests can stay in a Deluxe room? | yes |
| 0.9508 | What refund applies to cancellations made less than 24 hours before check-in? | What refund applies to cancellations made 24 to 48 hours before check-in? | yes |
| 0.95 | Do you offer early check-out? | Do you offer early check-in? | yes |

Guarded false negatives at the recommended threshold: 27 (missed reuse; correctness is preserved because these fall back to normal RAG).

## Tamil / Tanglish shadow evaluation (bypassed in `hotel-v1`)

- `RETRIEVAL_QUERY` guarded: 25 lookups, 10 expected reuse; at the English threshold: TP 6, FP 0, FN 4, recall 0.6; isolation violations 0.
- `SEMANTIC_SIMILARITY` guarded: 25 lookups, 10 expected reuse; at the English threshold: TP 5, FP 0, FN 5, recall 0.5; isolation violations 0.

## Limitations

- Optimistic bias: the guard lexicon and the dataset were written together, including terms for the held-out hard negatives (e.g. 'minimum occupancy', 'vaping', 'pillow', 'service animal'). The held-out split is blind for the similarity threshold but not for the guard lexicon; zero false positives here does not prove zero false positives on unseen phrasing.
- Precision depends on the guard: similarity alone reaches zero false positives only at 0.99 for RETRIEVAL_QUERY (recall ~1-3%) and never on the SEMANTIC_SIMILARITY tuning grid.
- Synthetic single-domain (hotel) dataset written for this evaluation; real visitor phrasing, typos, and longer questions are under-represented. Thresholds must be re-evaluated per domain and on real traffic.
- Guard signatures use a versioned hotel lexicon (`hotel-v1`); they are not a universal policy. Unmapped discriminating words (e.g. 'heated', 'balcony' outside the lexicon) rely on similarity alone.
- The held-out split is smaller than the tuning split and has fewer distractor seeds per index, so held-out zero-FP is necessary but not sufficient evidence.
- Tamil/Tanglish detection and lexicons are heuristic and evaluated only as a shadow; they stay bypassed.
- Evaluation embeds questions in batches; production embeds one query per request. The batch-vs-single check compares a small sample only.
- Answer correctness of reuse is judged by question-equivalence labels, not by comparing generated answers; live answer comparison is part of the Step 09.02b benchmark.
