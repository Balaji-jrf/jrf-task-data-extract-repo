"""Focused tests for Bedrock profile requests and multi-document research chat."""
from __future__ import annotations

import json
import threading
import time
import unittest
from unittest.mock import patch

from extraction_models import get_model
from extraction_chunker import chunk_ocr
from extraction_pipeline import (
    MAX_PARALLEL_CHUNKS,
    _converse,
    _validate_chunk_result,
    run_extraction_pipeline,
)
from lambda_extraction_processor import _chat_against_results, lambda_handler
from lambda_extraction_retrieval import lambda_handler as retrieval_handler


class BedrockProfileTests(unittest.TestCase):
    def test_us_claude_profiles_use_the_us_east_runtime(self):
        self.assertEqual(
            get_model("us.anthropic.claude-sonnet-4-6")["region"],
            "us-east-1",
        )
        self.assertEqual(
            get_model("us.anthropic.claude-haiku-4-5-20251001-v1:0")["region"],
            "us-east-1",
        )

    @patch("extraction_pipeline._bedrock")
    def test_converse_does_not_send_mutually_exclusive_sampling_options(self, bedrock):
        client = bedrock.return_value
        client.converse.return_value = {
            "output": {"message": {"content": [{"text": "ok"}]}}
        }

        self.assertEqual(
            _converse("us.anthropic.claude-sonnet-4-6", "system", "prompt"),
            "ok",
        )
        inference_config = client.converse.call_args.kwargs["inferenceConfig"]
        self.assertIn("temperature", inference_config)
        self.assertNotIn("topP", inference_config)

    def test_event_display_text_is_the_verified_source_quote(self):
        quotation = "In 1892, the district officer authorized repairs to the Kere tank."
        result = _validate_chunk_result({
            "events": [{
                "description": "This established administrative oversight of water infrastructure.",
                "date": "1892",
                "actors": ["district officer"],
                "location": "Kere",
                "quotation": quotation,
            }],
        }, {"page": 1, "text": quotation})

        self.assertEqual(result["events"][0]["description"], quotation)


class MultiDocumentChatTests(unittest.TestCase):
    @patch("lambda_extraction_processor._converse")
    def test_chat_qualifies_and_validates_citations_by_source_document(self, converse):
        converse.return_value = json.dumps({
            "answer": "The records describe irrigation repairs.",
            "key_facts": [],
            "citations": [
                {"document_id": "doc-1", "evidence_id": "E0001", "page": 2},
                {"document_id": "doc-2", "evidence_id": "E9999", "page": 9},
            ],
            "entities_mentioned": [],
            "confidence": "high",
        })
        results = [
            {
                "document_id": "doc-1",
                "doc_name": "Report one",
                "evidence": [{
                    "evidence_id": "E0001",
                    "page": 2,
                    "theme_id": "T10",
                    "statement": "The district repaired the irrigation tank.",
                    "quotation": "The district repaired the irrigation tank.",
                }],
            },
            {
                "document_id": "doc-2",
                "doc_name": "Report two",
                "evidence": [{
                    "evidence_id": "E0001",
                    "page": 3,
                    "theme_id": "T05",
                    "statement": "The community requested water access.",
                    "quotation": "The community requested water access.",
                }],
            },
        ]

        answer = _chat_against_results("How were irrigation tanks repaired?", results, "amazon.nova-lite-v1:0")

        self.assertEqual(
            answer["citations"],
            [{
                "document_id": "doc-1",
                "document_name": "Report one",
                "evidence_id": "E0001",
                "page": 2,
                "quotation": "The district repaired the irrigation tank.",
                "theme_id": "T10",
            }],
        )
        prompt = converse.call_args.args[2]
        self.assertIn("doc-1:E0001", prompt)
        self.assertIn("doc-2:E0001", prompt)

    def test_rejects_more_than_four_documents_before_loading_results(self):
        response = lambda_handler({
            "requestContext": {"http": {"method": "POST"}},
            "rawPath": "/api/extraction/chat",
            "body": json.dumps({
                "question": "Compare the documents",
                "documents": [{"document_id": f"doc-{index}"} for index in range(5)],
            }),
        }, None)

        self.assertEqual(response["statusCode"], 400)
        self.assertIn("at most 4", json.loads(response["body"])["detail"])


class LargeDocumentPipelineTests(unittest.TestCase):
    def test_default_chunk_limit_splits_large_page_text(self):
        source_text = " ".join(["word"] * 2500)
        chunks = list(chunk_ocr({
            "elements": [{"page": 1, "text": source_text}],
        }, "doc-1"))

        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(chunk["text"]) <= 10000 for chunk in chunks))
        self.assertEqual(" ".join(chunk["text"] for chunk in chunks), source_text)

    @patch("extraction_pipeline._bedrock")
    @patch("extraction_pipeline._document_understanding", return_value={})
    @patch("extraction_pipeline._extract_chunk")
    def test_chunks_run_concurrently_and_results_keep_source_order(
        self, extract_chunk, _document_understanding, _bedrock,
    ):
        active = 0
        max_active = 0
        lock = threading.Lock()

        def fake_extract(chunk, _model_id):
            nonlocal active, max_active
            with lock:
                active += 1
                max_active = max(max_active, active)
            time.sleep(0.03)
            with lock:
                active -= 1
            return {
                "evidence": [{
                    "theme_id": "T01",
                    "statement": f"Finding from page {chunk['page']}.",
                    "quotation": chunk["text"],
                    "confidence": 0.9,
                }],
            }

        extract_chunk.side_effect = fake_extract
        chunks = [
            {"page": page, "text": f"Verbatim source phrase {page}."}
            for page in range(1, 5)
        ]

        result = run_extraction_pipeline(chunks, "amazon.nova-lite-v1:0")

        self.assertGreater(max_active, 1)
        self.assertLessEqual(max_active, MAX_PARALLEL_CHUNKS)
        self.assertEqual([item["page"] for item in result["evidence"]], [1, 2, 3, 4])


class HistoricalResultRetrievalTests(unittest.TestCase):
    @patch("lambda_extraction_retrieval._get_full_result")
    @patch("lambda_extraction_retrieval._get_job")
    @patch("lambda_extraction_retrieval.results_table")
    def test_completed_result_loads_from_index_after_job_record_expires(
        self, results_table, get_job, get_full_result,
    ):
        results_table.get_item.return_value = {
            "Item": {
                "document_id": "doc-1",
                "job_id": "job-1",
                "s3_key": "jrf-task/extractions/doc-1/job-1.json",
            },
        }
        get_full_result.return_value = {
            "document_id": "doc-1",
            "job_id": "job-1",
            "evidence": [],
        }

        response = retrieval_handler({
            "requestContext": {"http": {"method": "GET"}},
            "rawPath": "/api/extraction/results/doc-1/job-1",
        }, None)

        self.assertEqual(response["statusCode"], 200)
        body = json.loads(response["body"])
        self.assertEqual(body["result"]["job_id"], "job-1")
        get_job.assert_not_called()
        get_full_result.assert_called_once_with("jrf-task/extractions/doc-1/job-1.json")

    @patch("lambda_extraction_retrieval._get_job", return_value=None)
    @patch("lambda_extraction_retrieval.results_table")
    def test_unknown_result_still_returns_not_found(self, results_table, _get_job):
        results_table.get_item.return_value = {}

        response = retrieval_handler({
            "requestContext": {"http": {"method": "GET"}},
            "rawPath": "/api/extraction/results/doc-1/missing-job",
        }, None)

        self.assertEqual(response["statusCode"], 404)
        self.assertEqual(json.loads(response["body"])["detail"], "Result not found")


if __name__ == "__main__":
    unittest.main()
