# Evaluation 3 — KB Self-Learning Impact (Illustrative Simulation)

**Kind:** `illustrative simulation` (not measured longitudinal telemetry)  
**Method:** Parameterised simulation across 20 ticket scenarios holding the confidence threshold strictly constant at **`threshold = 0.82`** before vs after verified KB ingestion (+0.15 confidence boost when a verified KB solution matches).

> **Illustrative Simulation Disclaimer:** The +15.0pp lift reflects a parameterised +0.15 confidence boost on verified KB matches under a constant `0.82` threshold to illustrate the SECI feedback mechanism, rather than longitudinal production data.

| Phase | Threshold | Auto-Resolved | Rate |
| :---- | :-------- | :------------ | :--- |
| Before KB ingestion | 0.82 | 11/20 | 55.0% |
| After KB ingestion (illustrative simulation) | 0.82 | 14/20 | 70.0% |

**Lift:** +15.0 percentage points at constant threshold 0.82.

### Interpretation

KB self-learning ingests only non-overridden auto-resolutions (quality gate: CCEP selected AUTO_RESOLVE and zero operator overrides within the review window).
Routine repeat tickets matching verified KB entries cross the fixed `0.82` bar, while high-risk items (billing disputes, security incidents, production DB outages) remain escalated.
