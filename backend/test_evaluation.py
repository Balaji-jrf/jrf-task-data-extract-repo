"""Tests for extraction_evaluation and the /api/extraction/evaluation routes."""
from __future__ import annotations

import json
import os
import unittest
from unittest.mock import patch

os.environ.setdefault("AWS_DEFAULT_REGION", "ap-southeast-2")
os.environ.setdefault("AWS_LAMBDA_FUNCTION_NAME", "jrf-task-extraction-processor")

import extraction_evaluation as ev  # noqa: E402
import lambda_extraction_processor as processor  # noqa: E402

RESULT = {
    "model_id": "amazon.nova-pro-v1:0", "duration_seconds": 20.0, "theme_source": "builtin",
    "usage": {"input_tokens": 1_000_000, "output_tokens": 100_000},
    "quality": {"chunks": 4, "chunks_failed": 0, "chunks_recovered": 1, "reliable": True,
                "proposed": {"evidence": 10, "entities": 5, "relationships": 0, "events": 5, "governance": 0},
                "kept": {"evidence": 8, "entities": 5, "relationships": 0, "events": 3, "governance": 0},
                "rejected": {"evidence": 2}},
    "theme_catalogue": [{"theme_id": f"T{i:02d}", "theme_name": f"Theme {i}"} for i in range(1, 19)],
    "themes": [{"theme_id": "T01", "evidence_count": 5}, {"theme_id": "T02", "evidence_count": 3},
               {"theme_id": "T03", "evidence_count": 0}],
    "evidence": [{"evidence_id": f"E{i:04d}", "theme_id": "T01", "statement": f"s{i}", "quotation": f"q{i}",
                  "page": i, "confidence": 0.8} for i in range(1, 9)],
    "entities": [{"name": "Dewan", "type": "person", "page": 1}],
    "events": [{"event_id": "EV0001", "date": "1915", "page": 2}],
    "relationships": [], "governance_matrix": [],
}


class RunMetricTests(unittest.TestCase):
    def test_run_metrics(self):
        m = ev.run_metrics(RESULT, {"job_id": "j1", "document_id": "d1", "total_pages": 10})
        self.assertEqual(m["grounding_rate"], round(16 / 20, 4))
        self.assertEqual(m["evidence_grounding_rate"], 0.8)
        self.assertEqual(m["themes_with_evidence"], 2)
        self.assertEqual(m["theme_coverage"], round(2 / 18, 4))
        self.assertEqual(m["seconds_per_page"], 2.0)
        self.assertEqual(m["cost_usd"], round(0.8 + 0.1 * 3.2, 4))  # Nova Pro list price
        self.assertEqual(m["cost_per_page_usd"], round(m["cost_usd"] / 10, 5))

    def test_old_runs_without_quality_have_no_grounding_rate(self):
        old = {k: v for k, v in RESULT.items() if k != "quality"}
        self.assertIsNone(ev.run_metrics(old)["grounding_rate"])

    def test_consistency_between_repeated_runs(self):
        a = ev.run_signature(RESULT)
        b = ev.run_signature({**RESULT, "evidence": RESULT["evidence"][:4]})
        c = ev.consistency([a, b])
        self.assertEqual(c["evidence"], 0.5)
        self.assertEqual(c["entities"], 1.0)
        self.assertIsNone(ev.consistency([a]))


class JudgeTests(unittest.TestCase):
    @patch("extraction_evaluation.converse")
    def test_judge_scores_faithfulness_and_theme_relevance(self, fake):
        fake.return_value = (json.dumps({"verdicts": [
            {"n": 1, "supported": "yes", "on_theme": "yes"},
            {"n": 2, "supported": "partial", "on_theme": "no"},
            {"n": 3, "supported": "no", "on_theme": "yes"},
            {"n": 4, "supported": "yes", "on_theme": "yes"}]}), {"output_tokens": 50})
        out = ev.judge_run({**RESULT, "evidence": RESULT["evidence"][:4]}, "j1")
        self.assertEqual(out["judge_model"], "us.anthropic.claude-haiku-4-5-20251001-v1:0")  # not the judged model
        self.assertEqual(out["judged"], 4)
        self.assertEqual(out["faithfulness"], 0.625)
        self.assertEqual(out["theme_relevance"], 0.75)

    def test_a_model_never_judges_itself(self):
        haiku = "us.anthropic.claude-haiku-4-5-20251001-v1:0"
        self.assertNotEqual(ev.default_judge(haiku), haiku)


class HumanMetricTests(unittest.TestCase):
    def test_precision_recall_f1_chronology(self):
        review = ev.clean_review({
            "ratings": {"accuracy": 4, "interpretation": 3, "completeness": 9},
            "items": {"evidence:E0001": {"verdict": "correct"}, "evidence:E0002": {"verdict": "correct"},
                      "evidence:E0003": {"verdict": "partial"}, "evidence:E0004": {"verdict": "wrong", "error": "not_in_document"},
                      "events:EV0001": {"verdict": "wrong", "error": "wrong_date"}, "bogus:1": {"verdict": "correct"}},
            "missing": [{"section": "evidence", "text": "missed fact", "page": 3}, {"section": "nope", "text": "x"}],
            "complete": True,
        })
        self.assertEqual(review["ratings"], {"accuracy": 4, "interpretation": 3})  # 9 is out of range
        self.assertEqual(len(review["items"]), 5)
        self.assertEqual(len(review["missing"]), 1)
        m = ev.human_metrics(review, RESULT)
        ev_sec = m["sections"]["evidence"]
        self.assertEqual(ev_sec["precision"], 0.625)      # (2 + 0.5) / 4
        self.assertEqual(ev_sec["recall"], round(2.5 / 3.5, 4))
        self.assertEqual(m["chronology_accuracy"], 0.0)
        self.assertEqual(m["hallucination_rate"], 0.2)
        self.assertEqual(m["rating_mean"], 3.5)

    def test_recall_hidden_until_review_is_complete(self):
        review = ev.clean_review({"items": {"evidence:E0001": {"verdict": "correct"}, "evidence:E0002": {"verdict": "wrong"}}})
        m = ev.human_metrics(review, RESULT)
        self.assertEqual(m["precision"], 0.5)
        self.assertIsNone(m["recall"])
        self.assertIsNone(m["f1"])

    def test_old_cut_off_run_is_unreliable(self):
        old = {k: v for k, v in RESULT.items() if k != "quality"}
        old["chunking"] = {"truncated_chunks": 9}
        old["chunk_count"] = 9
        self.assertEqual(ev.run_metrics(old)["run_status"], "unreliable")
        old["chunking"] = {"truncated_chunks": 0}
        self.assertEqual(ev.run_metrics(old)["run_status"], "unknown")

    def test_recall_from_independent_reference(self):
        review = ev.clean_review({"items": {"evidence:E0001": {"verdict": "correct"}, "evidence:E0002": {"verdict": "correct"}},
                                  "reference_found": {"R001": "yes", "R002": "no", "R003": "partial", "R004": "no"}})
        review["reference_total"] = 4
        m = ev.human_metrics(review, RESULT)
        self.assertEqual(m["recall"], 0.375)
        self.assertEqual(m["recall_source"], "reference")
        self.assertEqual(m["f1"], round(2 * 1.0 * 0.375 / 1.375, 4))
        review["reference_total"] = 5  # one reference item not yet marked
        self.assertIsNone(ev.human_metrics(review, RESULT)["recall"])

    def test_reference_items_added_after_first_review_are_left_out(self):
        old = {"items": [{"id": "R001", "section": "events", "text": "a", "added_at": "2026-12-16T10:00:00+00:00"}],
               "first_review_at": "2026-12-16T11:00:00+00:00"}
        new = ev.stamp_reference({"items": [{"id": "R001", "section": "events", "text": "a"},
                                            {"id": "R002", "section": "events", "text": "c"}]}, old, "2026-12-16T12:00:00+00:00")
        self.assertEqual(new["items"][0]["added_at"], "2026-12-16T10:00:00+00:00")
        self.assertEqual(ev.blind_reference_ids(new), ["R001"])

    def test_edited_reference_item_counts_as_new(self):
        old = {"items": [{"id": "R001", "section": "events", "text": "a", "added_at": "2026-12-16T10:00:00+00:00"}],
               "first_review_at": "2026-12-16T11:00:00+00:00"}
        new = ev.stamp_reference({"items": [{"id": "R001", "section": "events", "text": "b"}]}, old, "2026-12-16T12:00:00+00:00")
        self.assertEqual(ev.blind_reference_ids(new), [])

    def test_empty_reviews_are_not_counted(self):
        self.assertIsNone(ev.combine_human([{"reviewed": 0, "ratings": {}}]))

    def test_combine_reviewers(self):
        a = {"precision": 0.8, "recall": 0.6, "f1": 0.69, "ratings": {"accuracy": 4}, "reviewed": 10, "missing": 2, "errors": {"wrong_date": 1}}
        b = {"precision": 0.6, "recall": 0.4, "f1": 0.48, "ratings": {"accuracy": 2}, "reviewed": 5, "missing": 1, "errors": {"wrong_date": 2}}
        c = ev.combine_human([a, b])
        self.assertEqual(c["precision"], 0.7)
        self.assertEqual(c["ratings"]["accuracy"], 3.0)
        self.assertEqual(c["errors"], {"wrong_date": 3})

    def test_blind_label_is_stable_and_hides_model(self):
        self.assertEqual(ev.blind_label("j1", "d1"), ev.blind_label("j1", "d1"))
        self.assertTrue(ev.blind_label("j1", "d1").startswith("Output "))


def _event(method, path, body=None, qs=None, token="good"):
    return {"requestContext": {"http": {"method": method}}, "rawPath": "/prod" + path,
            "headers": {"authorization": f"Bearer {token}"} if token else {},
            "body": json.dumps(body) if body is not None else None, "queryStringParameters": qs}


class RouteTests(unittest.TestCase):
    def setUp(self):
        self.store = {"res/j1.json": RESULT}
        self.summary = {"document_id": "d1", "job_id": "j1", "s3_key": "res/j1.json", "model_id": "amazon.nova-pro-v1:0",
                        "total_pages": 10, "doc_name": "Dewan"}
        patches = [
            patch.object(processor, "_s3_json", side_effect=lambda k: self.store.get(k)),
            patch.object(processor, "_put_json", side_effect=lambda k, v: self.store.__setitem__(k, json.loads(json.dumps(v, default=str)))),
            patch.object(processor, "_list_keys", side_effect=lambda p: [k for k in self.store if k.startswith(p)]),
            patch.object(processor, "_all_results", return_value=[self.summary]),
            patch.object(processor, "_load_result_from_s3", return_value=RESULT),
            patch.object(processor, "lambda_client"),
            patch.object(processor, "_signed_in_user", side_effect=lambda t: "soumya" if t == "good" else None),
        ]
        self.mocks = [p.start() for p in patches]
        self.addCleanup(patch.stopall)

    def test_table_review_and_judge_flow(self):
        r = processor.lambda_handler(_event("GET", "/api/extraction/evaluation/d1"), None)
        body = json.loads(r["body"])
        self.assertEqual(r["statusCode"], 200)
        self.assertEqual(body["runs"][0]["grounding_rate"], 0.8)
        self.assertIsNone(body["runs"][0]["human"])
        self.assertTrue(any(k.startswith("jrf-task/evaluation/metrics/j1") for k in self.store))  # cached

        review = {"reviewer": "Someone Else", "ratings": {"accuracy": 5}, "items": {"evidence:E0001": {"verdict": "correct"}}}
        r = processor.lambda_handler(_event("POST", "/api/extraction/evaluation/d1/j1/reviews", review, token=None), None)
        self.assertEqual(r["statusCode"], 401)  # must be signed in
        r = processor.lambda_handler(_event("POST", "/api/extraction/evaluation/d1/j1/reviews", review), None)
        self.assertEqual(r["statusCode"], 200)
        self.assertIn("jrf-task/evaluation/reviews/d1/j1/soumya.json", self.store)  # name from the sign-in, not the body

        r = processor.lambda_handler(_event("GET", "/api/extraction/evaluation/d1/j1/reviews"), None)
        self.assertEqual(json.loads(r["body"])["mine"]["ratings"], {"accuracy": 5})

        self.assertIn("first_review_at", self.store["jrf-task/evaluation/references/d1/soumya.json"])  # set on first look at AI output
        r = processor.lambda_handler(_event("POST", "/api/extraction/evaluation/d1/reference", {
            "items": [{"section": "evidence", "text": "Tank repairs funded by the Durbar", "page": 4}]}), None)
        self.assertEqual(json.loads(r["body"])["reference"]["items"][0]["id"], "R001")
        self.assertIn("jrf-task/evaluation/references/d1/soumya.json", self.store)

        r = processor.lambda_handler(_event("POST", "/api/extraction/evaluation/d1/j1/judge", {}, token=None), None)
        self.assertEqual(r["statusCode"], 401)
        r = processor.lambda_handler(_event("POST", "/api/extraction/evaluation/d1/j1/judge", {}), None)
        self.assertEqual(r["statusCode"], 202)
        self.assertTrue(self.mocks[5].invoke.called)

        r = processor.lambda_handler(_event("GET", "/api/extraction/evaluation"), None)
        run = json.loads(r["body"])["runs"][0]
        self.assertEqual(run["human"]["reviewers"], 1)
        self.assertEqual(run["judge"]["status"], "running")

    @patch("extraction_evaluation.converse")
    def test_async_judge_writes_result(self, fake):
        fake.return_value = ('{"verdicts": [{"n": 1, "supported": "yes", "on_theme": "yes"}]}', {})
        processor.lambda_handler({"eval_judge": True, "document_id": "d1", "job_id": "j1"}, None)
        out = self.store["jrf-task/evaluation/judge/j1.json"]
        self.assertEqual(out["status"], "done")
        self.assertEqual(out["faithfulness"], 1.0)


if __name__ == "__main__":
    unittest.main()


class PageTextRouteTest(unittest.TestCase):
    def test_returns_ocr_text_per_page_without_tables(self):
        pages = {"total_pages": 2, "pages": [{"page": 1, "printed": "3", "text": "Famine relief", "tables": [1]},
                                             {"page": 2, "printed": None, "text": "Plague"}]}
        with patch.object(processor, "_load_pages", return_value=pages) as load:
            res = processor._evaluation_route("GET", "/prod/api/extraction/evaluation/doc1/pages", {"headers": {}})
        load.assert_called_once()
        body = json.loads(res["body"])
        self.assertEqual(res["statusCode"], 200)
        self.assertEqual(body["pages"][0], {"page": 1, "printed": "3", "text": "Famine relief"})
        self.assertEqual(len(body["pages"]), 2)
