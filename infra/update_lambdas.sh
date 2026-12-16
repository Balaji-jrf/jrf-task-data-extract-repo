#!/usr/bin/env bash
# update_lambdas.sh — push new code to the two existing extraction Lambdas.
# Leaves environment variables, routes and the role as they are; adds the read
# permissions the v2 worker needs and turns off AWS's automatic async retries.
#
#   ./infra/update_lambdas.sh            # build + deploy
#   ./infra/update_lambdas.sh --dry-run  # build dist/*.zip only
set -euo pipefail

REGION="${REGION:-ap-southeast-2}"
ACCOUNT="${ACCOUNT:-931092012939}"
S3_BUCKET="${S3_BUCKET:-jrf-task-ocr-931092012939-ap-southeast-2}"
PROCESSOR_FN="${PROCESSOR_FN:-jrf-task-extraction-processor}"
RETRIEVAL_FN="${RETRIEVAL_FN:-jrf-task-extraction-retrieval}"
ROLE_NAME="${ROLE_NAME:-jrf-task-extraction-role}"

cd "$(dirname "$0")/../backend"
mkdir -p dist && rm -f dist/processor.zip dist/retrieval.zip
zip -q dist/processor.zip lambda_extraction_processor.py extraction_chunker.py extraction_models.py \
  extraction_pipeline.py extraction_themes.py extraction_evaluation.py
zip -q dist/retrieval.zip lambda_extraction_retrieval.py
echo "Built backend/dist/processor.zip and backend/dist/retrieval.zip"
[[ "${1:-}" == "--dry-run" ]] && exit 0

aws iam put-role-policy --role-name "$ROLE_NAME" --policy-name "jrf-task-extraction-v2-reads" --policy-document "{
  \"Version\": \"2012-10-17\",
  \"Statement\": [
    {\"Effect\": \"Allow\", \"Action\": [\"dynamodb:GetItem\", \"dynamodb:Scan\"], \"Resource\": [
      \"arn:aws:dynamodb:$REGION:$ACCOUNT:table/jrf-task-ocr-DocumentOCR\",
      \"arn:aws:dynamodb:$REGION:$ACCOUNT:table/jrf-task-data-EntityTaxonomy\"]},
    {\"Effect\": \"Allow\", \"Action\": [\"s3:GetObject\"], \"Resource\": [\"arn:aws:s3:::$S3_BUCKET/processed/*\"]},
    {\"Effect\": \"Allow\", \"Action\": [\"s3:DeleteObject\"], \"Resource\": [\"arn:aws:s3:::$S3_BUCKET/jrf-task/extractions/_state/*\"]}
  ]}"
echo "Role policy jrf-task-extraction-v2-reads set on $ROLE_NAME"

aws lambda update-function-code --function-name "$PROCESSOR_FN" --zip-file fileb://dist/processor.zip \
  --region "$REGION" --output text --query 'LastModified'
aws lambda update-function-code --function-name "$RETRIEVAL_FN" --zip-file fileb://dist/retrieval.zip \
  --region "$REGION" --output text --query 'LastModified'
aws lambda put-function-event-invoke-config --function-name "$PROCESSOR_FN" --maximum-retry-attempts 0 \
  --region "$REGION" --output text --query 'FunctionArn'
echo "Done. Optional env on $PROCESSOR_FN: MAX_CHUNK_CHARS (14000), EXTRACTION_MAX_CONCURRENCY (4), CHUNK_MAX_TOKENS (12000, capped per model)."
