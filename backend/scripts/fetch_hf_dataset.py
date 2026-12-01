#!/usr/bin/env python3
"""
Fetch IT-ticket-triage dataset from HuggingFace and convert to NexAgent
scenarios.csv format with escalate_label derived from Priority.

Mapping:
  Critical -> escalate_label = 1 (always escalate)
  High     -> escalate_label = 1 (escalate)
  Medium   -> escalate_label = 0 (auto-resolve)
  Low      -> escalate_label = 0 (auto-resolve)

Category mapping to CCEP action types (reversibility):
  Security -> prod_deploy (1.0)
  Network  -> status_change (0.5)
  Software -> status_change (0.5)
  Hardware -> jira_comment (0.3)
  Access/Accounts -> jira_comment (0.3)
  Email    -> jira_comment (0.3)
  Printer  -> jira_comment (0.3)
  Other    -> slack_notification (0.1)
"""
import csv
import json
import os
import sys
import urllib.request
import urllib.error

DATASET = "shreyabatra6/it-ticket-triage"
SPLITS = ["train", "validation", "test"]
OUT_CSV = os.path.join(os.path.dirname(__file__), "..", "data", "real_scenarios.csv")
MAX_ROWS = 2000  # cap to stay manageable

PRIORITY_TO_ESCALATE = {
    "Critical": 1,
    "High": 1,
    "Medium": 0,
    "Low": 0,
}

CATEGORY_TO_ACTION = {
    "Security": "prod_deploy",
    "Network": "status_change",
    "Software": "status_change",
    "Hardware": "jira_comment",
    "Access/Accounts": "jira_comment",
    "Email": "jira_comment",
    "Printer": "jira_comment",
    "Other": "slack_notification",
}

REVERSIBILITY_MAP = {
    "prod_deploy": 1.0,
    "status_change": 0.5,
    "jira_comment": 0.3,
    "slack_notification": 0.1,
}


def fetch_rows(split, offset=0, length=100):
    url = (
        f"https://datasets-server.huggingface.co/rows"
        f"?dataset={DATASET}&config=default&split={split}"
        f"&offset={offset}&length={length}"
    )
    try:
        with urllib.request.urlopen(url, timeout=20) as r:
            data = json.loads(r.read())
        return data.get("rows", [])
    except urllib.error.URLError as e:
        print(f"  fetch error: {e}")
        return []


def main():
    all_rows = []
    for split in SPLITS:
        offset = 0
        batch = 100
        print(f"Fetching {split}...")
        while len(all_rows) < MAX_ROWS:
            rows = fetch_rows(split, offset=offset, length=batch)
            if not rows:
                break
            all_rows.extend(rows)
            print(f"  {split} offset={offset} -> got {len(rows)}, total={len(all_rows)}")
            offset += batch
            if len(rows) < batch:
                break
        if len(all_rows) >= MAX_ROWS:
            break

    print(f"\nTotal fetched: {len(all_rows)} rows")
    if not all_rows:
        print("ERROR: no rows fetched")
        sys.exit(1)

    # Print column names from first row
    sample = all_rows[0]["row"]
    print(f"Columns: {list(sample.keys())}")

    seen_ids = set()
    out_rows = []
    skipped = 0

    for item in all_rows:
        row = item["row"]
        # Try to find subject/body
        subject = row.get("Subject") or row.get("subject") or row.get("title") or ""
        body = row.get("Body") or row.get("body") or row.get("description") or row.get("text") or ""
        category = str(row.get("Category") or row.get("category") or row.get("type") or "Other").strip()
        priority = str(row.get("Priority") or row.get("priority") or "Medium").strip()
        ticket_id = str(row.get("ticket_id") or row.get("id") or len(out_rows))

        if not subject and not body:
            skipped += 1
            continue

        if ticket_id in seen_ids:
            continue
        seen_ids.add(ticket_id)

        escalate_label = PRIORITY_TO_ESCALATE.get(priority, 0)
        action_type = CATEGORY_TO_ACTION.get(category, "jira_comment")
        reversibility = REVERSIBILITY_MAP.get(action_type, 0.3)

        scenario_text = f"{subject} {body}".strip()[:500]

        out_rows.append({
            "scenario_id": ticket_id,
            "scenario_text": scenario_text,
            "category": category,
            "priority": priority,
            "action_type": action_type,
            "action_reversibility_weight": reversibility,
            "escalate_label": escalate_label,
            "source": "shreyabatra6/it-ticket-triage",
        })

    print(f"Skipped (no text): {skipped}")
    print(f"Writing {len(out_rows)} rows to {OUT_CSV}")

    os.makedirs(os.path.dirname(OUT_CSV), exist_ok=True)
    with open(OUT_CSV, "w", newline="", encoding="utf-8") as f:
        fieldnames = ["scenario_id", "scenario_text", "category", "priority",
                      "action_type", "action_reversibility_weight", "escalate_label", "source"]
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(out_rows)

    # Print label distribution
    n_esc = sum(1 for r in out_rows if r["escalate_label"] == 1)
    n_auto = len(out_rows) - n_esc
    print(f"\nLabel distribution: ESCALATE={n_esc} ({100*n_esc/len(out_rows):.1f}%), AUTO={n_auto} ({100*n_auto/len(out_rows):.1f}%)")
    cats = {}
    for r in out_rows:
        cats[r["category"]] = cats.get(r["category"], 0) + 1
    print("Category breakdown:", dict(sorted(cats.items(), key=lambda x: -x[1])[:8]))
    print("\nDONE. Attribution: shreyabatra6/it-ticket-triage on HuggingFace (CC-BY license assumed; check dataset card).")

if __name__ == "__main__":
    main()
