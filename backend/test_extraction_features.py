"""Tests for chunking, grounded validation, resumable jobs, research Q&A and retrieval."""
from __future__ import annotations

import json
import threading
import time
import unittest
from unittest.mock import MagicMock, patch

import extraction_pipeline as pipeline
from extraction_chunker import build_pages, chunk_ocr
from extraction_models import get_model
from extraction_pipeline import (
    MAX_PARALLEL_CHUNKS, _aggregate_themes, assemble_result, converse, extract_chunks, validate_chunk_result,
)
from extraction_themes import themes_from_rows
import lambda_extraction_processor as processor
from lambda_extraction_processor import _bm25_rank, _chat, lambda_handler
from lambda_extraction_retrieval import lambda_handler as retrieval_handler
import lambda_extraction_retrieval as retrieval

THEMES = [{"id": "WATER", "name": "Irrigation & Water", "keywords": ["tank", "canal"]},
          {"id": "REVENUE", "name": "Revenue", "keywords": ["revenue", "lakhs"]}]
THEME_IDS = {t["id"] for t in THEMES}

OCR = {
    "total_pages": 3,
    "elements": [
        {"page": 1, "text": "THE MYSORE REPORT", "bbox": [0.3, 0.05, 0.7, 0.08]},
        {"page": 2, "text": "Gross Revenue 272.92", "bbox": [0.2, 0.62, 0.6, 0.64]},
    ],
    "layout": [
        {"type": "header", "page": 2, "text": "ADMINISTRATION REPORT", "bbox": [0.3, 0.01, 0.7, 0.03]},
        {"type": "header", "page": 3, "text": "ADMINISTRATION REPORT", "bbox": [0.3, 0.01, 0.7, 0.03]},
        {"type": "title", "page": 1, "text": "THE MYSORE REPORT", "bbox": [0.3, 0.05, 0.7, 0.08]},
        {"type": "text", "page": 1, "text": "In 1892 the district officer authorized repairs to the Kere tank near Bidar town.", "bbox": [0.1, 0.2, 0.9, 0.3]},
        {"type": "section_header", "page": 2, "text": "Finance", "bbox": [0.1, 0.1, 0.5, 0.12]},
        {"type": "text", "page": 2, "text": "The revenue for the year stood as follows in the table below.", "bbox": [0.1, 0.2, 0.9, 0.3]},
        {"type": "table", "page": 2, "text": "", "bbox": [0.1, 0.6, 0.9, 0.8]},
        {"type": "page_number", "page": 2, "text": "14", "bbox": [0.5, 0.95, 0.52, 0.97]},
        {"type": "text", "page": 3, "text": "Canal maintenance was financed by the local fund board every year since 1901.", "bbox": [0.1, 0.4, 0.9, 0.5]},
    ],
    "tables": [{"page": 2, "bbox": [0.1, 0.6, 0.9, 0.8], "rows": [["Item", "Lakhs"], ["Gross Revenue", "272.92"], ["Net revenue", "237.18"]]}],
    "figures": [{"page": 3, "bbox": [0.2, 0.6, 0.6, 0.9], "image_s3_key": "processed/d/fig.png"}],
}


class ChunkerTests(unittest.TestCase):
    def test_pages_are_marked_tables_rendered_once_and_furniture_dropped(self):
        chunks = list(chunk_ocr(OCR, "doc-1"))
        self.assertEqual(len(chunks), 1)
        text = chunks[0]["text"]
        self.assertIn("[[PAGE 1]]", text)
        self.assertIn("[[PAGE 2 | printed p. 14]]", text)
        self.assertIn("[TABLE T2.1 | page 2]", text)
        self.assertIn("| Gross Revenue | 272.92 |", text)
        self.assertNotIn("Gross Revenue 272.92", text)  # OCR line inside the table is not repeated
        self.assertNotIn("ADMINISTRATION REPORT", text)  # running head
        self.assertIn("## Finance", text)
        self.assertIn("[FIGURE F3.1 | page 3]", text)
        self.assertEqual(chunks[0]["table_ids"], ["T2.1"])
        self.assertEqual(chunks[0]["pages"], [1, 2, 3])

    def test_pages_pack_into_chunks_and_big_pages_split(self):
        ocr = {"layout": [{"type": "text", "page": p, "text": " ".join(["word"] * 400), "bbox": [0, 0.1, 1, 0.2]} for p in range(1, 7)]}
        ocr["layout"].append({"type": "text", "page": 7, "text": " ".join(["long"] * 3000), "bbox": [0, 0.1, 1, 0.2]})
        chunks = list(chunk_ocr(ocr, "d", max_chars=5000))
        self.assertTrue(all(c["char_count"] <= 5000 for c in chunks))
        self.assertEqual(chunks[0]["pages"], [1, 2])  # whole pages packed together
        page7 = [c for c in chunks if c["page"] == 7]
        self.assertGreater(len(page7), 1)
        self.assertIn("[[PAGE 7 | part 2]]", page7[1]["text"])

    def test_pages_without_layout_fall_back_to_lines(self):
        chunks = list(chunk_ocr({"elements": [{"page": 1, "text": "Only lines here"}]}, "d"))
        self.assertIn("Only lines here", chunks[0]["text"])

    def test_build_pages_for_question_answering(self):
        pages = build_pages(OCR)
        self.assertEqual([p["page"] for p in pages], [1, 2, 3])
        self.assertEqual(pages[1]["printed"], "14")
        self.assertEqual(pages[1]["tables"][0]["ref"], "T2.1")


class ValidationTests(unittest.TestCase):
    def setUp(self):
        self.chunk = list(chunk_ocr(OCR, "doc-1"))[0]

    def test_quotes_are_checked_on_the_page_and_pages_corrected(self):
        out = validate_chunk_result({"evidence": [
            {"theme_id": "WATER", "page": 3, "statement": "Tank repairs were authorised.", "confidence": 0.9,
             "quotation": "the district officer authorized repairs to the Kere tank"},
            {"theme_id": "WATER", "page": 1, "statement": "Made up.", "confidence": 0.9,
             "quotation": "the collector built twelve new canals in the valley"},
            {"theme_id": "OTHER", "page": 1, "statement": "Unknown theme.", "confidence": 0.9,
             "quotation": "the district officer authorized repairs to the Kere tank"},
        ]}, self.chunk, THEME_IDS)
        self.assertEqual(len(out["evidence"]), 1)
        self.assertEqual(out["evidence"][0]["page"], 1)  # corrected from 3
        self.assertEqual(out["evidence"][0]["bbox"], [0.1, 0.2, 0.9, 0.3])

    def test_table_evidence_is_linked_to_its_table(self):
        out = validate_chunk_result({"evidence": [
            {"theme_id": "REVENUE", "page": 2, "source": "table", "table_id": "T2.1", "statement": "Gross revenue was 272.92 lakhs.",
             "confidence": 0.95, "quotation": "Gross Revenue | 272.92"},
        ]}, self.chunk, THEME_IDS)
        self.assertEqual(out["evidence"][0]["source_type"], "table")
        self.assertEqual(out["evidence"][0]["table_id"], "T2.1")
        self.assertEqual(out["evidence"][0]["bbox"], [0.1, 0.6, 0.9, 0.8])

    def test_event_text_is_the_verified_quote_and_entities_must_appear(self):
        quote = "In 1892 the district officer authorized repairs to the Kere tank"
        out = validate_chunk_result({
            "events": [{"date": "1892", "actors": ["district officer"], "page": 1, "quotation": quote}],
            "entities": [{"type": "location", "name": "Bidar", "page": 1}, {"type": "person", "name": "Mr. Nobody"}],
            "governance": [{"resource": "canals", "actor": "local fund board", "page": 3,
                            "quotation": "Canal maintenance was financed by the local fund board"},
                           {"resource": "wells", "actor": "?", "page": 3}],
        }, self.chunk, THEME_IDS)
        self.assertEqual(out["events"][0]["description"], quote)
        self.assertEqual([e["name"] for e in out["entities"]], ["Bidar"])
        self.assertEqual(len(out["governance"]), 1)
        self.assertEqual(out["governance"][0]["page"], 3)


class ThemeTests(unittest.TestCase):
    def test_themes_come_from_active_taxonomy_rows(self):
        themes = themes_from_rows([
            {"entity_key": "water", "display_name": "Water", "is_active": True, "keywords": ["tank"]},
            {"entity_key": "OFF", "display_name": "Off", "is_active": False},
            {"entity_key": "__SETTING__document_tags", "value": ["x"], "is_active": True},
        ])
        self.assertEqual([t["id"] for t in themes], ["WATER"])

    def test_status_is_grounded_in_evidence(self):
        claims = [{"theme_id": "WATER", "status": "PRESENT", "summary": "s", "page": 1},
                  {"theme_id": "REVENUE", "status": "PRESENT", "summary": "s", "page": 1}]
        ev = [{"theme_id": "WATER", "page": p, "table_id": None} for p in (1, 2, 3)]
        out = {t["theme_id"]: t for t in _aggregate_themes(THEMES, claims, ev)}
        self.assertEqual(out["WATER"]["status"], "PRESENT")
        self.assertEqual(out["REVENUE"]["status"], "UNCERTAIN")  # claimed but no verified quote


class ExtractionRunTests(unittest.TestCase):
    @patch("extraction_pipeline._bedrock")
    def test_converse_returns_text_and_usage(self, bedrock):
        bedrock.return_value.converse.return_value = {
            "output": {"message": {"content": [{"text": "ok"}]}}, "usage": {"inputTokens": 10, "outputTokens": 3},
        }
        text, usage = converse("us.anthropic.claude-sonnet-4-6", "system", "prompt")
        self.assertEqual(text, "ok")
        self.assertEqual(usage["input_tokens"], 10)
        self.assertNotIn("topP", bedrock.return_value.converse.call_args.kwargs["inferenceConfig"])

    @patch("extraction_pipeline._bedrock")
    @patch("extraction_pipeline.converse")
    def test_chunks_run_concurrently_and_can_stop_and_resume(self, fake_converse, _bedrock):
        active = max_active = calls = 0
        lock = threading.Lock()

        def fake(_model, _system, user, max_tokens=0):
            nonlocal active, max_active, calls
            with lock:
                active += 1
                calls += 1
                max_active = max(max_active, active)
            time.sleep(0.03)
            with lock:
                active -= 1
            page = int(user.split("[[PAGE ")[1].split("]]")[0])
            return json.dumps({"evidence": [{"theme_id": "WATER", "page": page, "statement": "x", "confidence": 0.9,
                                             "quotation": f"verbatim source phrase number {page} about tanks"}]}), {"input_tokens": 5}

        fake_converse.side_effect = fake
        ocr = {"layout": [{"type": "text", "page": p, "text": f"Verbatim source phrase number {p} about tanks. " + "filler " * 300,
                           "bbox": [0, 0.1, 1, 0.2]} for p in range(1, 9)]}
        chunks = list(chunk_ocr(ocr, "d", max_chars=2500))
        self.assertEqual(len(chunks), 8)

        stop_after = {"n": 0}
        done = extract_chunks(chunks, "amazon.nova-lite-v1:0", THEMES, {},
                              should_stop=lambda: stop_after.__setitem__("n", stop_after["n"] + 1) or stop_after["n"] > 3)
        self.assertLess(len(done), 8)
        done = extract_chunks(chunks, "amazon.nova-lite-v1:0", THEMES, done)
        self.assertEqual(len(done), 8)
        self.assertGreater(max_active, 1)
        self.assertLessEqual(max_active, MAX_PARALLEL_CHUNKS)

        with patch("extraction_pipeline.converse", return_value=("{}", {})):
            result = assemble_result(chunks, done, "amazon.nova-lite-v1:0", THEMES, "dynamodb", time.time())
        self.assertEqual([e["page"] for e in result["evidence"]], list(range(1, 9)))
        self.assertEqual(result["themes"][0]["theme_id"], "WATER")
        self.assertEqual(result["themes"][0]["status"], "PRESENT")
        self.assertEqual(result["usage"]["input_tokens"], 40)


class ThrottleTests(unittest.TestCase):
    @patch("extraction_pipeline.THROTTLE_COOLDOWN_S", 0.05)
    @patch("extraction_pipeline._bedrock")
    @patch("extraction_pipeline.converse")
    def test_throttled_chunks_are_requeued_not_fatal(self, fake_converse, _bedrock):
        from botocore.exceptions import ClientError
        calls = {}
        lock = threading.Lock()

        def fake(_model, _system, user, max_tokens=0):
            page = int(user.split("[[PAGE ")[1].split("]]")[0])
            with lock:
                calls[page] = calls.get(page, 0) + 1
                first = calls[page] == 1
            if first and page % 2 == 0:
                raise ClientError({"Error": {"Code": "ThrottlingException", "Message": "Too many requests"}}, "Converse")
            return json.dumps({"evidence": []}), {"input_tokens": 1}

        fake_converse.side_effect = fake
        ocr = {"layout": [{"type": "text", "page": p, "text": f"Page {p} text. " + "filler " * 300,
                           "bbox": [0, 0.1, 1, 0.2]} for p in range(1, 7)]}
        chunks = list(chunk_ocr(ocr, "d", max_chars=2500))
        done = extract_chunks(chunks, "amazon.nova-lite-v1:0", THEMES, {})
        self.assertEqual(len(done), len(chunks))
        self.assertTrue(all(n == 2 for p, n in calls.items() if p % 2 == 0))

    @patch("extraction_pipeline.THROTTLE_COOLDOWN_S", 0.01)
    @patch("extraction_pipeline.THROTTLE_REQUEUES", 2)
    @patch("extraction_pipeline._bedrock")
    @patch("extraction_pipeline.converse")
    def test_gives_up_after_repeated_throttling(self, fake_converse, _bedrock):
        from botocore.exceptions import ClientError
        fake_converse.side_effect = ClientError({"Error": {"Code": "ThrottlingException", "Message": "x"}}, "Converse")
        ocr = {"layout": [{"type": "text", "page": 1, "text": "Page one. " + "filler " * 50, "bbox": [0, 0.1, 1, 0.2]}]}
        with self.assertRaises(ClientError):
            extract_chunks(list(chunk_ocr(ocr, "d")), "amazon.nova-lite-v1:0", THEMES, {})
        self.assertEqual(fake_converse.call_count, 3)


class WorkerTests(unittest.TestCase):
    def _patches(self, job):
        jobs = MagicMock()
        jobs.get_item.return_value = {"Item": job}
        return jobs

    def test_stale_or_finished_invocations_exit(self):
        for job in ({"status": "completed"}, {"status": "running", "segment": 3}):
            jobs = self._patches(job)
            with patch.object(processor, "jobs_table", jobs), patch.object(processor, "_fetch_ocr") as fetch:
                processor._run_worker({"job_id": "j", "document_id": "d", "model_id": "amazon.nova-lite-v1:0", "segment": 1})
            fetch.assert_not_called()

    def test_worker_saves_progress_and_continues_near_the_time_limit(self):
        jobs = self._patches({"status": "queued"})
        ocr = {"layout": [{"type": "text", "page": p, "text": "word " * 600, "bbox": [0, 0, 1, 1]} for p in range(1, 5)]}
        context = MagicMock()
        context.get_remaining_time_in_millis.return_value = processor.SAFETY_MS  # no time left for chunks
        with patch.object(processor, "jobs_table", jobs), \
             patch.object(processor, "_fetch_ocr", return_value=ocr), \
             patch.object(processor, "load_themes", return_value=(THEMES, "dynamodb")), \
             patch.object(processor, "extract_chunks", side_effect=lambda chunks, *a, **k: a[2]), \
             patch.object(processor, "_put_json") as put, \
             patch.object(processor, "_continue") as cont:
            processor._run_worker({"job_id": "j", "document_id": "d", "model_id": "amazon.nova-lite-v1:0"}, context)
        put.assert_called_once()
        self.assertTrue(put.call_args.args[0].endswith("_state/j.json"))
        cont.assert_called_once()
        self.assertEqual(cont.call_args.args[2], 1)


class ResearchChatTests(unittest.TestCase):
    def test_bm25_prefers_pages_with_query_terms(self):
        ranked = _bm25_rank(["tank", "repairs"], [{"text": "Revenue table lakhs"}, {"text": "tank repairs at Kere tank"}])
        self.assertEqual(ranked[0][1]["text"], "tank repairs at Kere tank")

    @patch("lambda_extraction_processor.converse")
    def test_chat_reads_pages_and_tables_and_verifies_citations(self, fake_converse):
        pages = build_pages(OCR)
        docs = [{"document_id": "doc-1", "doc_name": "Mysore report", "pages": pages, "result": None},
                {"document_id": "doc-2", "doc_name": "Other", "pages": [{"page": 1, "text": "Nothing about it.", "tables": []}], "result": None}]

        def fake(_model, _system, user, max_tokens=0):
            self.assertIn("| Gross Revenue | 272.92 |", user)
            sid = next(line.split("]")[0][1:] for line in user.splitlines() if line.startswith("[S") and "page 2" in line)
            return json.dumps({"answer": f"Gross revenue was 272.92 lakhs [{sid}].",
                               "citations": [{"source": sid, "quotation": "Gross Revenue | 272.92"}, {"source": "S99"}],
                               "confidence": "high"}), {}

        fake_converse.side_effect = fake
        out = _chat("What was the gross revenue in lakhs?", docs, "amazon.nova-lite-v1:0")
        self.assertEqual(len(out["citations"]), 1)
        c = out["citations"][0]
        self.assertEqual((c["document_id"], c["page"], c["printed_page"]), ("doc-1", 2, "14"))
        self.assertTrue(c["quotation_verified"])
        self.assertEqual(c["tables"], ["T2.1"])

    def test_rejects_more_than_four_documents(self):
        response = lambda_handler({
            "requestContext": {"http": {"method": "POST"}},
            "rawPath": "/api/extraction/chat",
            "body": json.dumps({"question": "Compare", "documents": [{"document_id": f"doc-{i}"} for i in range(5)]}),
        }, None)
        self.assertEqual(response["statusCode"], 400)
        self.assertIn("at most 4", json.loads(response["body"])["detail"])


class RetrievalTests(unittest.TestCase):
    @patch("lambda_extraction_retrieval._get_full_result")
    @patch("lambda_extraction_retrieval._get_job")
    @patch("lambda_extraction_retrieval.results_table")
    def test_completed_result_loads_from_index(self, results_table, get_job, get_full_result):
        results_table.get_item.return_value = {"Item": {"document_id": "doc-1", "job_id": "job-1", "s3_key": "k.json"}}
        get_full_result.return_value = {"document_id": "doc-1", "job_id": "job-1", "evidence": []}
        response = retrieval_handler({"requestContext": {"http": {"method": "GET"}},
                                      "rawPath": "/api/extraction/results/doc-1/job-1"}, None)
        self.assertEqual(response["statusCode"], 200)
        get_job.assert_not_called()

    @patch("lambda_extraction_retrieval._get_job", return_value=None)
    @patch("lambda_extraction_retrieval.results_table")
    def test_unknown_result_returns_not_found(self, results_table, _get_job):
        results_table.get_item.return_value = {}
        response = retrieval_handler({"requestContext": {"http": {"method": "GET"}},
                                      "rawPath": "/api/extraction/results/doc-1/missing"}, None)
        self.assertEqual(response["statusCode"], 404)

    def test_compare_keeps_two_runs_of_the_same_model_apart(self):
        summaries = [{"job_id": "a", "model_id": "m", "s3_key": "a"}, {"job_id": "b", "model_id": "m", "s3_key": "b"}]
        full = {"themes": [{"theme_id": "WATER", "theme_name": "Water", "status": "PRESENT"}], "evidence": [{}]}
        with patch.object(retrieval, "_list_results", return_value=summaries), \
             patch.object(retrieval, "_get_full_result", return_value=full):
            out = retrieval._compare_results("doc-1")
        self.assertEqual([r["job_id"] for r in out["runs"]], ["a", "b"])
        self.assertEqual(set(out["theme_comparison"][0]["runs"]), {"a", "b"})


class RobustAnswerTests(unittest.TestCase):
    """Cut-off and non-JSON answers (the cause of empty Claude/Mistral runs)."""

    def setUp(self):
        ocr = {"layout": [{"type": "text", "page": p, "text": f"Verbatim source phrase number {p} about tanks. " + "filler " * 300,
                           "bbox": [0, 0.1, 1, 0.2]} for p in range(1, 5)]}
        self.chunk = list(chunk_ocr(ocr, "d", max_chars=20000))[0]

    @staticmethod
    def _answer(pages):
        return json.dumps({"evidence": [{"theme_id": "WATER", "page": p, "statement": "x", "confidence": 0.9,
                                         "quotation": f"verbatim source phrase number {p} about tanks"} for p in pages]})

    def test_salvage_keeps_completed_items(self):
        full = self._answer([1, 2, 3])
        cut = full[: full.rfind("{") + 25]  # third item cut mid-way
        got = pipeline.salvage_json(cut)
        self.assertEqual([e["page"] for e in got["evidence"]], [1, 2])
        self.assertIsNone(pipeline.salvage_json('{"evidence": [{"theme_id": "WA'))
        self.assertEqual(pipeline.salvage_json('{"themes_found": [], "evidence": [{"a": "}"}, {"b'), {"themes_found": [], "evidence": [{"a": "}"}]})

    def test_parse_ignores_reasoning_and_fences(self):
        self.assertEqual(pipeline.parse_json('<think>hmm {x}</think>\n```json\n{"a": 1}\n```', None), {"a": 1})

    @patch("extraction_pipeline.converse")
    def test_cut_off_answer_is_split_and_rerun(self, fake):
        calls = []

        def answer(_m, _s, user, max_tokens=0):
            calls.append(user)
            if len(calls) == 1:  # whole excerpt: cut off
                return self._answer([1, 2])[:60], {"stop_reason": "max_tokens", "output_tokens": max_tokens}
            pages = sorted({int(x.split("]]")[0].split()[0]) for x in user.split("[[PAGE ")[1:]})
            return self._answer(pages), {"stop_reason": "end_turn", "output_tokens": 50}

        fake.side_effect = answer
        res = pipeline._extract_one(self.chunk, "us.anthropic.claude-haiku-4-5-20251001-v1:0", "sys", THEME_IDS)
        self.assertEqual(len(calls), 3)
        self.assertEqual(sorted(e["page"] for e in res["evidence"]), [1, 2, 3, 4])
        self.assertEqual(res["stats"]["status"], "recovered")
        self.assertTrue(res["stats"]["truncated"])
        self.assertEqual(fake.call_args.kwargs["max_tokens"], 12000)

    @patch("extraction_pipeline.converse")
    def test_non_json_answer_is_retried_once(self, fake):
        fake.side_effect = [("Sure! Here are the findings.", {"stop_reason": "end_turn"}),
                            (self._answer([1]), {"stop_reason": "end_turn"})]
        res = pipeline._extract_one(self.chunk, "mistral.ministral-3-8b-instruct", "sys", THEME_IDS)
        self.assertEqual(len(res["evidence"]), 1)
        self.assertEqual(res["stats"]["retried"], 1)
        self.assertLessEqual(fake.call_args.kwargs["max_tokens"], 8000)

    @patch("extraction_pipeline.converse")
    def test_unreadable_run_is_marked_unreliable(self, fake):
        fake.return_value = ("no json here", {"stop_reason": "end_turn"})
        done = {str(self.chunk["chunk_index"]): pipeline._extract_one(self.chunk, "amazon.nova-lite-v1:0", "sys", THEME_IDS)}
        self.assertEqual(done[str(self.chunk["chunk_index"])]["stats"]["status"], "failed")
        with patch("extraction_pipeline.converse", return_value=("{}", {})):
            result = assemble_result([self.chunk], done, "amazon.nova-lite-v1:0", THEMES, "dynamodb", time.time())
        self.assertFalse(result["quality"]["reliable"])
        self.assertEqual(result["quality"]["chunks_failed"], 1)

    @patch("extraction_pipeline.converse")
    def test_rejected_quotes_are_counted(self, fake):
        bad = json.loads(self._answer([1]))
        bad["evidence"].append({"theme_id": "WATER", "page": 1, "statement": "x", "confidence": 0.9,
                                "quotation": "a sentence that does not appear anywhere in the document"})
        fake.return_value = (json.dumps(bad), {"stop_reason": "end_turn"})
        done = {"0": pipeline._extract_one(self.chunk, "amazon.nova-lite-v1:0", "sys", THEME_IDS)}
        with patch("extraction_pipeline.converse", return_value=("{}", {})):
            result = assemble_result([self.chunk], {str(self.chunk["chunk_index"]): done["0"]},
                                     "amazon.nova-lite-v1:0", THEMES, "dynamodb", time.time())
        q = result["quality"]
        self.assertEqual((q["proposed"]["evidence"], q["kept"]["evidence"], q["rejected"]["evidence"]), (2, 1, 1))
        self.assertEqual(q["rejection_rate"]["evidence"], 0.5)


class ModelTests(unittest.TestCase):
    def test_us_profiles_use_us_east(self):
        self.assertEqual(get_model("us.anthropic.claude-sonnet-4-6")["region"], "us-east-1")


class ModelQuirkTests(unittest.TestCase):
    @patch("extraction_pipeline._bedrock")
    def test_nova_2_lite_is_called_through_its_inference_profile(self, bedrock):
        bedrock.return_value.converse.return_value = {
            "output": {"message": {"content": [{"text": "{}"}]}}, "usage": {}, "stopReason": "end_turn"}
        converse("amazon.nova-2-lite-v1:0", "system", "prompt", max_tokens=16000)
        kwargs = bedrock.return_value.converse.call_args.kwargs
        self.assertEqual(kwargs["modelId"], "global.amazon.nova-2-lite-v1:0")
        self.assertEqual(kwargs["inferenceConfig"]["maxTokens"], 16000)
        converse("amazon.nova-lite-v1:0", "system", "prompt")
        self.assertEqual(bedrock.return_value.converse.call_args.kwargs["modelId"], "amazon.nova-lite-v1:0")

    def test_list_closed_with_brace_is_repaired(self):
        from extraction_pipeline import parse_json
        bad = '{"themes_found": [{"theme_id": "WATER"}, {"theme_id": "LAND"}}, "evidence": [{"q": "a, b",}]}'
        out = parse_json(bad, None)
        self.assertEqual([t["theme_id"] for t in out["themes_found"]], ["WATER", "LAND"])
        self.assertEqual(out["evidence"][0]["q"], "a, b")

    @patch("extraction_pipeline.converse")
    def test_document_level_call_retries_then_parses(self, fake):
        from extraction_pipeline import ask_json
        fake.side_effect = [("Sure, here is the summary.", {"output_tokens": 5}),
                            ('{"title": "Dewan\'s Address"}', {"output_tokens": 7})]
        usage = {}
        out = ask_json("mistral.ministral-3-8b-instruct", "sys", "text", 1500, usage, "Document understanding")
        self.assertEqual(out["title"], "Dewan's Address")
        self.assertEqual(fake.call_count, 2)
        self.assertEqual(usage["output_tokens"], 12)

    def test_theme_summaries_accept_several_shapes(self):
        from extraction_pipeline import theme_summaries_from
        self.assertEqual(theme_summaries_from({"summaries": [{"theme_id": "T01", "summary": "A (p. 2)."}]}), {"T01": "A (p. 2)."})
        self.assertEqual(theme_summaries_from({"T02": "B"}), {"T02": "B"})
        self.assertEqual(theme_summaries_from({"T03": {"summary": "C"}}), {"T03": "C"})
        self.assertEqual(theme_summaries_from(None), {})


if __name__ == "__main__":
    unittest.main()
