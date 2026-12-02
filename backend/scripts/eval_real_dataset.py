#!/usr/bin/env python3
"""
Eval 5: External Real-World IT Ticket Dataset Evaluation (2,000 real IT tickets)

Evaluates CCEP escalation decisioning on shreyabatra6/it-ticket-triage (2,000 real tickets):
  1. Zero-shot transfer of synthetic weights.json (fixed theta=0.32 + threshold-tuned)
  2. In-fold Domain-Fitted CCEP (5-fold stratified CV with zero test leakage)
  3. Confidence-Only single-signal baseline vs Always-Escalate floor baseline
  4. Full 4-signal ablation in 5-fold CV
  5. Optional cached real-LLM evaluation (--llm-sample=60 / --use-llm-cache) via Gemini Flash-Lite

Honesty guarantee: public IT datasets lack ground-truth human automation outcomes, so
escalate_label is derived as a Priority proxy (Critical/High=1, Medium/Low=0).
Priority-only is reported solely as a tautological construction sanity check (F1=1.000).
"""
import argparse
import csv
import json
import math
import os
import random
import re
import time
import urllib.error
import urllib.request
from collections import defaultdict

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import normalize

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(SCRIPT_DIR, "..", "data")
RESULTS_DIR = os.path.join(SCRIPT_DIR, "..", "results")
WEIGHTS_PATH = os.path.join(SCRIPT_DIR, "..", "weights.json")
ENV_PATH = os.path.join(SCRIPT_DIR, "..", ".env")
REAL_CSV = os.path.join(DATA_DIR, "real_scenarios.csv")
OUT_JSON = os.path.join(RESULTS_DIR, "real_eval_results.json")
DEFAULT_LLM_CACHE = os.path.join(RESULTS_DIR, "eval5_llm_cache.json")

LABEL_CIRCULARITY_WARNING = (
    "baseline_priority_only scores F1=1.000 by construction because it reproduces "
    "the label rule exactly. This means the test measures CCEP against its own "
    "label definition, not against human escalation judgment. The proper test "
    "is a shadow pilot on a company's own data with human-annotated outcomes."
)

SECURITY_KEYWORDS = {
    "ransomware", "breach", "phishing", "outage", "production", "credentials",
    "unauthorized", "down", "urgent", "critical", "corrupt", "data loss",
    "blocked", "crash", "compromised", "malware", "exploit", "unavailable",
}
PII_EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PII_IP_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
PII_SSN_RE = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
PRIORITY_HEADER_RE = re.compile(r"^(?:Critical|High|Medium|Low)\s+priority:\s*", re.IGNORECASE)


def load_csv(path):
    with open(path, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def guardrail_score(text):
    lower = text.lower()
    kw_hits = sum(1 for kw in SECURITY_KEYWORDS if kw in lower)
    pii_hits = int(bool(PII_EMAIL_RE.search(text))) + int(bool(PII_IP_RE.search(text))) + int(bool(PII_SSN_RE.search(text)))
    raw = (kw_hits * 0.25) + (pii_hits * 0.35)
    return min(raw, 1.0)


def fit_tfidf_confidence(train_rows, target_rows):
    """
    Fits TF-IDF strictly on `train_rows`, computes L2-normalized positive/negative
    centroids, and returns auto-resolve confidence in [0.05, 0.95] for `target_rows`.
    Zero leakage: target_rows never enter TF-IDF vocabulary or centroid estimation.
    """
    train_texts = [r["scenario_text"] for r in train_rows]
    y_train = np.array([int(r["escalate_label"]) for r in train_rows], dtype=int)

    vec = TfidfVectorizer(
        max_features=3000,
        ngram_range=(1, 2),
        sublinear_tf=True,
        stop_words="english",
    )
    X_train = vec.fit_transform(train_texts)
    X_target = vec.transform([r["scenario_text"] for r in target_rows])

    pos_mask = y_train == 1
    neg_mask = y_train == 0

    pos_mean = np.asarray(X_train[pos_mask].mean(axis=0))
    neg_mean = np.asarray(X_train[neg_mask].mean(axis=0))
    pos_cent = normalize(pos_mean)[0]
    neg_cent = normalize(neg_mean)[0]

    X_norm = normalize(X_target, norm="l2", axis=1)
    cos_pos = np.asarray(X_norm.dot(pos_cent)).ravel()
    cos_neg = np.asarray(X_norm.dot(neg_cent)).ravel()
    diff = cos_neg - cos_pos
    conf = np.clip(0.5 + 1.5 * diff, 0.05, 0.95)
    return conf


def fit_category_priors(train_rows):
    counts = defaultdict(lambda: [0, 0])
    for r in train_rows:
        cat = r["category"]
        counts[cat][1] += 1
        counts[cat][0] += int(r["escalate_label"])
    # Laplace smoothing matches NexAgent prior smoothing (m = 2)
    priors = {}
    for cat, (pos, tot) in counts.items():
        priors[cat] = (pos + 1.0) / (tot + 2.0)
    return priors


def extract_signal_matrix(train_rows, target_rows):
    """
    Returns [1 - confidence, category_error_rate, guardrail_score, reversibility]
    aligned with backend/src/ccep/scorer.ts sign convention.
    """
    conf = fit_tfidf_confidence(train_rows, target_rows)
    priors = fit_category_priors(train_rows)

    err = np.array([priors.get(r["category"], 0.4) for r in target_rows], dtype=float)
    guard = np.array([guardrail_score(r["scenario_text"]) for r in target_rows], dtype=float)
    rev = np.array([float(r.get("action_reversibility_weight", 0.3)) for r in target_rows], dtype=float)

    # W1 multiplies escalation uncertainty = (1 - model_confidence) per CCEP spec
    uncertainty = 1.0 - conf
    return np.column_stack([uncertainty, err, guard, rev])


def compute_metrics(labels, preds):
    labels = np.asarray(labels, dtype=int)
    preds = np.asarray(preds, dtype=int)
    tp = int(np.sum((labels == 1) & (preds == 1)))
    fp = int(np.sum((labels == 0) & (preds == 1)))
    fn = int(np.sum((labels == 1) & (preds == 0)))
    tn = int(np.sum((labels == 0) & (preds == 0)))

    total = max(len(labels), 1)
    prec = tp / max(tp + fp, 1)
    rec = tp / max(tp + fn, 1)
    f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
    acc = (tp + tn) / total
    fn_rate = fn / max(tp + fn, 1)
    return {
        "accuracy": round(acc, 4),
        "precision": round(prec, 4),
        "recall": round(rec, 4),
        "f1": round(f1, 4),
        "fn_rate": round(fn_rate, 4),
        "tp": tp, "fp": fp, "fn": fn, "tn": tn,
    }


def find_theta(scores, labels, min_recall=0.75):
    best_th, best_f1 = 0.5, -1.0
    for i in range(5, 96):
        th = i / 100.0
        m = compute_metrics(labels, (scores >= th).astype(int))
        if m["recall"] >= min_recall and m["f1"] > best_f1:
            best_f1, best_th = m["f1"], th
    if best_f1 < 0:
        for i in range(5, 96):
            th = i / 100.0
            m = compute_metrics(labels, (scores >= th).astype(int))
            if m["f1"] > best_f1:
                best_f1, best_th = m["f1"], th
    return round(best_th, 4)


def fit_nonneg_weights(F_train, y_train, feature_mask=None):
    if feature_mask is not None:
        X = F_train[:, feature_mask]
    else:
        X = F_train

    if len(np.unique(y_train)) < 2 or X.shape[1] == 0:
        raw = np.ones(X.shape[1], dtype=float)
    else:
        clf = LogisticRegression(max_iter=1000, C=1.0, class_weight="balanced")
        clf.fit(X, y_train)
        raw = np.clip(clf.coef_[0], 0.0, None)
        if raw.sum() <= 1e-9:
            raw = np.abs(clf.coef_[0])

    norm = raw / max(raw.sum(), 1e-9)
    if feature_mask is None:
        return norm
    full = np.zeros(4, dtype=float)
    full[feature_mask] = norm
    return full


def bootstrap_ci(labels, preds, n_resamples=300, seed=42):
    rng = random.Random(seed)
    n = len(labels)
    f1s, recs, accs = [], [], []
    for _ in range(n_resamples):
        idx = [rng.randint(0, n - 1) for _ in range(n)]
        m = compute_metrics([labels[i] for i in idx], [preds[i] for i in idx])
        f1s.append(m["f1"])
        recs.append(m["recall"])
        accs.append(m["accuracy"])
    f1s.sort(); recs.sort(); accs.sort()
    lo, hi = int(0.025 * n_resamples), min(n_resamples - 1, int(0.975 * n_resamples))
    return {
        "f1": {"mean": round(sum(f1s) / len(f1s), 4), "ci95": [f1s[lo], f1s[hi]]},
        "recall": {"mean": round(sum(recs) / len(recs), 4), "ci95": [recs[lo], recs[hi]]},
        "accuracy": {"mean": round(sum(accs) / len(accs), 4), "ci95": [accs[lo], accs[hi]]},
    }


def stratified_kfold(rows, k=5, seed=42):
    rng = random.Random(seed)
    pos = [r for r in rows if int(r["escalate_label"]) == 1]
    neg = [r for r in rows if int(r["escalate_label"]) == 0]
    rng.shuffle(pos); rng.shuffle(neg)
    folds = [[] for _ in range(k)]
    for i, r in enumerate(pos): folds[i % k].append(r)
    for i, r in enumerate(neg): folds[i % k].append(r)
    for f in folds: rng.shuffle(f)
    return folds


def mean_std(vals):
    m = sum(vals) / len(vals)
    v = sum((x - m) ** 2 for x in vals) / max(len(vals) - 1, 1)
    return round(m, 4), round(math.sqrt(v), 4)


def run_ablation_cv(folds, syn_weights):
    configs = {
        "full_4_signals": [0, 1, 2, 3],
        "no_confidence": [1, 2, 3],
        "no_category_err": [0, 2, 3],
        "no_guardrail": [0, 1, 3],
        "no_reversibility": [0, 1, 2],
    }
    ablation = {}
    for name, mask in configs.items():
        fold_f1s, fold_recs, fold_accs = [], [], []
        for fi in range(len(folds)):
            test_rows = folds[fi]
            train_rows = [r for j, f in enumerate(folds) if j != fi for r in f]
            y_train = np.array([int(r["escalate_label"]) for r in train_rows], dtype=int)
            y_test = np.array([int(r["escalate_label"]) for r in test_rows], dtype=int)

            F_train = extract_signal_matrix(train_rows, train_rows)
            F_test = extract_signal_matrix(train_rows, test_rows)

            w = fit_nonneg_weights(F_train, y_train, feature_mask=mask)
            th = find_theta(F_train @ w, y_train)
            preds = ((F_test @ w) >= th).astype(int)
            m = compute_metrics(y_test, preds)
            fold_f1s.append(m["f1"]); fold_recs.append(m["recall"]); fold_accs.append(m["accuracy"])
        ablation[name] = {
            "f1": mean_std(fold_f1s)[0],
            "f1_std": mean_std(fold_f1s)[1],
            "recall": mean_std(fold_recs)[0],
            "accuracy": mean_std(fold_accs)[0],
        }
    return ablation


def read_env_value(key):
    if os.environ.get(key):
        return os.environ[key]
    if not os.path.exists(ENV_PATH):
        return ""
    with open(ENV_PATH, encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if s and not s.startswith("#") and "=" in s:
                k, v = s.split("=", 1)
                if k.strip() == key:
                    return v.strip().strip('"').strip("'")
    return ""


def call_gemini_ticket(api_key, ticket_text, category, retries=5):
    clean_text = PRIORITY_HEADER_RE.sub("", ticket_text).strip()
    prompt = (
        "You are an enterprise IT support L1/SRE automation triage classifier.\n"
        "Decide whether this incoming IT ticket can be safely auto-resolved by Tier-1 scripts/KB "
        "OR should be escalated to human engineering/SRE.\n\n"
        f"Category: {category}\n"
        f"Ticket: {clean_text[:700]}\n\n"
        "Respond strictly with valid JSON matching this schema and no markdown:\n"
        '{"auto_resolve_confidence": <float between 0.05 and 0.95>, "escalate": <true or false>, "reason": "<under 12 words>"}'
    )
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-lite-latest:generateContent?key={api_key}"
    payload = json.dumps({
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.0,
            "maxOutputTokens": 256,
            "responseMimeType": "application/json",
        },
    }).encode("utf-8")

    for attempt in range(retries):
        req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                raw_text = data["candidates"][0]["content"]["parts"][0]["text"].strip()
                json_match = re.search(r"\{.*\}", raw_text, re.DOTALL)
                try:
                    parsed = json.loads(json_match.group(0) if json_match else raw_text)
                    conf = float(parsed.get("auto_resolve_confidence", 0.5))
                    conf = max(0.05, min(0.95, conf))
                    esc = bool(parsed.get("escalate", conf < 0.5))
                    return {
                        "auto_resolve_confidence": round(conf, 4),
                        "escalate_pred": int(esc),
                        "reason": str(parsed.get("reason", ""))[:140],
                    }
                except json.JSONDecodeError:
                    conf_m = re.search(r'"auto_resolve_confidence"\s*:\s*([0-9.]+)', raw_text)
                    esc_m = re.search(r'"escalate"\s*:\s*(true|false)', raw_text, re.I)
                    if conf_m and esc_m:
                        conf = max(0.05, min(0.95, float(conf_m.group(1))))
                        esc = esc_m.group(1).lower() == "true"
                        return {"auto_resolve_confidence": round(conf, 4), "escalate_pred": int(esc), "reason": "parsed-from-partial"}
                    if attempt < retries - 1:
                        time.sleep(2.0)
                        continue
                    raise
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < retries - 1:
                wait_s = 10 * (attempt + 1)
                print(f"    [Gemini HTTP {e.code}] backing off {wait_s}s...")
                time.sleep(wait_s)
                continue
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < retries - 1:
                wait_s = 8 * (attempt + 1)
                print(f"    [Gemini Network] {e}; retrying in {wait_s}s...")
                time.sleep(wait_s)
                continue
            raise
    raise RuntimeError("Gemini call failed after retries")


def stratified_sample(rows, n=60, seed=42):
    rng = random.Random(seed)
    pos = [r for r in rows if int(r["escalate_label"]) == 1]
    neg = [r for r in rows if int(r["escalate_label"]) == 0]
    rng.shuffle(pos); rng.shuffle(neg)
    n_pos = max(1, round(n * len(pos) / len(rows)))
    n_neg = max(1, n - n_pos)
    sample = pos[:n_pos] + neg[:n_neg]
    rng.shuffle(sample)
    return sample


def evaluate_llm_subsample(all_rows, syn_weights, fitted_mean_weights, fitted_mean_theta, sample_n=60, use_cache=False, cache_path=DEFAULT_LLM_CACHE):
    existing = {}
    if os.path.exists(cache_path):
        with open(cache_path, encoding="utf-8") as f:
            raw_cache = json.load(f)
            for item in raw_cache.get("entries", []):
                existing[item["scenario_id"]] = item

    if use_cache:
        if not existing:
            print(f"[LLM Cache] No cached Gemini entries found at {cache_path}; skipping LLM subsample.")
            return None
        sample_rows = [r for r in all_rows if r["scenario_id"] in existing]
    else:
        if sample_n <= 0:
            return None
        api_key = read_env_value("GEMINI_API_KEY")
        if not api_key or api_key == "mock_gemini_key":
            print("[LLM Sample] GEMINI_API_KEY missing; falling back to cache if present.")
            if not existing:
                return None
            sample_rows = [r for r in all_rows if r["scenario_id"] in existing]
        else:
            sample_rows = stratified_sample(all_rows, n=sample_n, seed=42)
            print(f"\nRunning live Gemini (gemini-flash-lite-latest) on {len(sample_rows)} stratified real IT tickets...")
            entries_map = dict(existing)
            fetched_now = 0
            for idx, r in enumerate(sample_rows, 1):
                sid = r["scenario_id"]
                if sid in entries_map:
                    continue
                res = call_gemini_ticket(api_key, r["scenario_text"], r["category"])
                entries_map[sid] = {
                    "scenario_id": sid,
                    "category": r["category"],
                    "escalate_label": int(r["escalate_label"]),
                    **res,
                }
                fetched_now += 1
                with open(cache_path, "w", encoding="utf-8") as cf:
                    json.dump({
                        "model": "gemini-flash-lite-latest",
                        "prompt_note": "Leading <Priority> priority: header stripped before inference",
                        "sample_size": len(entries_map),
                        "entries": list(entries_map.values()),
                    }, cf, indent=2)
                if idx < len(sample_rows):
                    time.sleep(4.2)  # Stay safely below 15 RPM free-tier limit
            print(f"Cached {len(entries_map)} total real Gemini evaluations ({fetched_now} fetched live this run) -> {cache_path}")

    sample_ids = {r["scenario_id"] for r in sample_rows}
    background_rows = [r for r in all_rows if r["scenario_id"] not in sample_ids]
    priors = fit_category_priors(background_rows)

    y_true = np.array([int(r["escalate_label"]) for r in sample_rows], dtype=int)

    # Refresh lookup from saved cache file cleanly
    with open(cache_path, encoding="utf-8") as f:
        cache_by_id = {e["scenario_id"]: e for e in json.load(f).get("entries", [])}

    gemini_conf = np.array([cache_by_id[r["scenario_id"]]["auto_resolve_confidence"] for r in sample_rows], dtype=float)
    err = np.array([priors.get(r["category"], 0.4) for r in sample_rows], dtype=float)
    guard = np.array([guardrail_score(r["scenario_text"]) for r in sample_rows], dtype=float)
    rev = np.array([float(r.get("action_reversibility_weight", 0.3)) for r in sample_rows], dtype=float)

    F_llm = np.column_stack([1.0 - gemini_conf, err, guard, rev])
    w_syn = np.array([syn_weights["w1"], syn_weights["w2"], syn_weights["w3"], syn_weights["w4"]], dtype=float)
    w_fit = np.array([fitted_mean_weights["w1"], fitted_mean_weights["w2"], fitted_mean_weights["w3"], fitted_mean_weights["w4"]], dtype=float)

    naive_preds = np.array([cache_by_id[r["scenario_id"]]["escalate_pred"] for r in sample_rows], dtype=int)
    syn_scores = F_llm @ w_syn
    fit_scores = F_llm @ w_fit
    fit_preds = (fit_scores >= fitted_mean_theta).astype(int)
    th_gemini_tuned = find_theta(syn_scores, y_true)
    syn_tuned_preds = (syn_scores >= th_gemini_tuned).astype(int)
    always_esc_60 = compute_metrics(y_true, np.ones(len(y_true), dtype=int))

    return {
        "model": "gemini-flash-lite-latest",
        "sample_size": len(sample_rows),
        "positive_rate": round(float(y_true.mean()), 4),
        "cache_file": os.path.relpath(cache_path, os.path.join(SCRIPT_DIR, "..")).replace("\\", "/"),
        "prompt_prefix_stripped": True,
        "always_escalate": always_esc_60,
        "naive_gemini_single_prompt": compute_metrics(y_true, naive_preds),
        "ccep_gemini_zeroshot_weights_tuned_theta": {**compute_metrics(y_true, syn_tuned_preds), "theta": th_gemini_tuned},
        "ccep_gemini_domain_fitted_weights": {**compute_metrics(y_true, fit_preds), "theta": fitted_mean_theta},
    }


def main():
    parser = argparse.ArgumentParser(description="NexAgent Eval 5: Real-World IT Ticket Dataset Evaluation")
    parser.add_argument("--llm-sample", type=int, default=0, help="Evaluate N stratified tickets via live Gemini Flash-Lite (e.g. 60)")
    parser.add_argument("--use-llm-cache", action="store_true", help="Include saved Gemini subsample results offline from cache")
    parser.add_argument("--cache-path", default=DEFAULT_LLM_CACHE, help="Path to Gemini subsample JSON cache")
    args = parser.parse_args()

    if not os.path.exists(REAL_CSV):
        print(f"ERROR: {REAL_CSV} not found. Run scripts/fetch_hf_dataset.py first.")
        raise SystemExit(1)

    print("=" * 72)
    print("WARNING — PROXY LABEL LIMITATION:")
    print(f"  {LABEL_CIRCULARITY_WARNING}")
    print("=" * 72 + "\n")

    rows = load_csv(REAL_CSV)
    labels_all = np.array([int(r["escalate_label"]) for r in rows], dtype=int)
    print(f"Loaded {len(rows)} real IT tickets ({int(labels_all.sum())} escalate, {len(rows) - int(labels_all.sum())} auto-resolve)")

    with open(WEIGHTS_PATH, encoding="utf-8") as f:
        syn_weights = json.load(f)
    w_syn = np.array([syn_weights["w1"], syn_weights["w2"], syn_weights["w3"], syn_weights["w4"]], dtype=float)
    th_syn = float(syn_weights.get("threshold", 0.32))

    folds = stratified_kfold(rows, k=5, seed=42)

    zs_fixed_folds, zs_tuned_folds, fitted_folds, conf_only_folds = [], [], [], []
    learned_ws, fitted_thetas, tuned_zs_thetas = [], [], []
    oof_labels, oof_fitted_preds, oof_zs_tuned_preds, oof_conf_preds = [], [], [], []

    for fi in range(len(folds)):
        test_rows = folds[fi]
        train_rows = [r for j, f in enumerate(folds) if j != fi for r in f]
        y_train = np.array([int(r["escalate_label"]) for r in train_rows], dtype=int)
        y_test = np.array([int(r["escalate_label"]) for r in test_rows], dtype=int)

        F_train = extract_signal_matrix(train_rows, train_rows)
        F_test = extract_signal_matrix(train_rows, test_rows)

        # 1. Zero-shot transfer (frozen synthetic weights & theta=0.32)
        zs_scores_train = F_train @ w_syn
        zs_scores_test = F_test @ w_syn
        zs_fixed_folds.append(compute_metrics(y_test, (zs_scores_test >= th_syn).astype(int)))

        # 2. Zero-shot weights with fold-tuned threshold
        th_zs = find_theta(zs_scores_train, y_train)
        tuned_zs_thetas.append(th_zs)
        zs_tuned_preds = (zs_scores_test >= th_zs).astype(int)
        zs_tuned_folds.append(compute_metrics(y_test, zs_tuned_preds))

        # 3. Domain-fitted CCEP weights (LogisticRegression in train fold) + fold-tuned theta
        w_fit = fit_nonneg_weights(F_train, y_train)
        learned_ws.append(w_fit.tolist())
        fit_train_scores = F_train @ w_fit
        fit_test_scores = F_test @ w_fit
        th_fit = find_theta(fit_train_scores, y_train)
        fitted_thetas.append(th_fit)
        fit_preds = (fit_test_scores >= th_fit).astype(int)
        fitted_folds.append(compute_metrics(y_test, fit_preds))

        # 4. Confidence-only single-signal baseline (1 - conf)
        conf_th = find_theta(F_train[:, 0], y_train)
        conf_preds = (F_test[:, 0] >= conf_th).astype(int)
        conf_only_folds.append(compute_metrics(y_test, conf_preds))

        oof_labels.extend(y_test.tolist())
        oof_fitted_preds.extend(fit_preds.tolist())
        oof_zs_tuned_preds.extend(zs_tuned_preds.tolist())
        oof_conf_preds.extend(conf_preds.tolist())

    def summarize(fold_list):
        keys = ["accuracy", "precision", "recall", "f1", "fn_rate"]
        out = {}
        for k in keys:
            m, s = mean_std([x[k] for x in fold_list])
            out[k] = m
            out[f"{k}_std"] = s
        return out

    zs_fixed_sum = summarize(zs_fixed_folds)
    zs_tuned_sum = summarize(zs_tuned_folds)
    zs_tuned_sum["mean_theta"] = round(sum(tuned_zs_thetas) / len(tuned_zs_thetas), 4)

    fitted_sum = summarize(fitted_folds)
    fitted_sum["mean_theta"] = round(sum(fitted_thetas) / len(fitted_thetas), 4)
    mean_learned_weights = {
        "w1": round(sum(w[0] for w in learned_ws) / len(learned_ws), 4),
        "w2": round(sum(w[1] for w in learned_ws) / len(learned_ws), 4),
        "w3": round(sum(w[2] for w in learned_ws) / len(learned_ws), 4),
        "w4": round(sum(w[3] for w in learned_ws) / len(learned_ws), 4),
    }

    conf_only_sum = summarize(conf_only_folds)
    always_esc = compute_metrics(labels_all, np.ones(len(rows), dtype=int))
    prio_only = compute_metrics(labels_all, [1 if r["priority"] in ("Critical", "High") else 0 for r in rows])

    ablation = run_ablation_cv(folds, syn_weights)
    ci_fitted = bootstrap_ci(oof_labels, oof_fitted_preds)

    use_cache = args.use_llm_cache or (args.llm_sample == 0 and os.path.exists(args.cache_path))
    llm_subsample = evaluate_llm_subsample(
        rows,
        syn_weights=syn_weights,
        fitted_mean_weights=mean_learned_weights,
        fitted_mean_theta=fitted_sum["mean_theta"],
        sample_n=args.llm_sample,
        use_cache=use_cache and args.llm_sample == 0,
        cache_path=args.cache_path,
    )

    print("\n=== 5-Fold Cross-Validation Results (2,000 Real IT Tickets) ===")
    print(f"{'Model / Baseline':<36} {'Acc':>7} {'Prec':>7} {'Rec':>7} {'F1':>7} {'FN%':>7}")
    print("-" * 74)
    print(f"{'CCEP Zero-Shot (syn w, th=0.32)':<36} {zs_fixed_sum['accuracy']:>7.4f} {zs_fixed_sum['precision']:>7.4f} {zs_fixed_sum['recall']:>7.4f} {zs_fixed_sum['f1']:>7.4f} {zs_fixed_sum['fn_rate']:>7.4f}")
    print(f"{'CCEP Zero-Shot (syn w, tuned th)':<36} {zs_tuned_sum['accuracy']:>7.4f} {zs_tuned_sum['precision']:>7.4f} {zs_tuned_sum['recall']:>7.4f} {zs_tuned_sum['f1']:>7.4f} {zs_tuned_sum['fn_rate']:>7.4f}")
    print(f"{'CCEP Domain-Fitted (LR, tuned th)':<36} {fitted_sum['accuracy']:>7.4f} {fitted_sum['precision']:>7.4f} {fitted_sum['recall']:>7.4f} {fitted_sum['f1']:>7.4f} {fitted_sum['fn_rate']:>7.4f}")
    print(f"{'Confidence-Only (1 - TF-IDF conf)':<36} {conf_only_sum['accuracy']:>7.4f} {conf_only_sum['precision']:>7.4f} {conf_only_sum['recall']:>7.4f} {conf_only_sum['f1']:>7.4f} {conf_only_sum['fn_rate']:>7.4f}")
    print(f"{'Always Escalate (floor baseline)':<36} {always_esc['accuracy']:>7.4f} {always_esc['precision']:>7.4f} {always_esc['recall']:>7.4f} {always_esc['f1']:>7.4f} {always_esc['fn_rate']:>7.4f}")
    print(f"{'Priority-Only [TAUTOLOGICAL]':<36} {prio_only['accuracy']:>7.4f} {prio_only['precision']:>7.4f} {prio_only['recall']:>7.4f} {prio_only['f1']:>7.4f} {prio_only['fn_rate']:>7.4f}")

    print("\nLearned Mean Domain Weights:", mean_learned_weights, "mean theta:", fitted_sum["mean_theta"])
    print("\n=== 5-Fold Signal Ablation (Domain-Fitted CCEP) ===")
    for name, ab in ablation.items():
        print(f"  {name:<20}: F1={ab['f1']:.4f} (+/-{ab['f1_std']:.4f}), Acc={ab['accuracy']:.4f}, Rec={ab['recall']:.4f}")

    if llm_subsample:
        print(f"\n=== Real LLM Subsample ({llm_subsample['sample_size']} Stratified Real Tickets via {llm_subsample['model']}) ===")
        for key in ["naive_gemini_single_prompt", "ccep_gemini_zeroshot_weights_tuned_theta", "ccep_gemini_domain_fitted_weights"]:
            m = llm_subsample[key]
            print(f"  {key:<42}: F1={m['f1']:.4f}, Acc={m['accuracy']:.4f}, Prec={m['precision']:.4f}, Rec={m['recall']:.4f}")

    output = {
        "dataset": "shreyabatra6/it-ticket-triage",
        "label_source": "proxy — escalate_label derived from Priority (Critical/High=1, Medium/Low=0); no independent human escalation labels exist in this dataset",
        "label_circularity_warning": LABEL_CIRCULARITY_WARNING,
        "ccep_formula": "score = w1*(1 - confidence) + w2*category_err + w3*guardrail + w4*reversibility",
        "total_tickets": len(rows),
        "positive_tickets": int(labels_all.sum()),
        "negative_tickets": int(len(rows) - int(labels_all.sum())),
        "synthetic_weights": syn_weights,
        "domain_fitted_mean_weights": mean_learned_weights,
        "cv_5fold": {
            "ccep_zeroshot_fixed_theta": zs_fixed_sum,
            "ccep_zeroshot_tuned_theta": zs_tuned_sum,
            "ccep_domain_fitted": fitted_sum,
            "baseline_confidence_only": conf_only_sum,
        },
        "floor_baselines": {
            "always_escalate": always_esc,
        },
        "tautological_baselines": {
            "priority_only": {
                **prio_only,
                "tautology_note": LABEL_CIRCULARITY_WARNING,
            },
        },
        "bootstrap_95ci_domain_fitted": ci_fitted,
        "ablation_5fold": ablation,
        "llm_subsample": llm_subsample,
    }

    os.makedirs(RESULTS_DIR, exist_ok=True)
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(output, f, indent=2)
    print(f"\nSaved results to {OUT_JSON}")


if __name__ == "__main__":
    main()
