#!/usr/bin/env bash
# deploy_infra.sh — Provision AWS resources for jrf-task-extraction
# Run from: jrf-task-dataextraction/infra/
# Prerequisites: AWS CLI configured, account 931092012939, region ap-southeast-2

set -euo pipefail

REGION="ap-southeast-2"
ACCOUNT="931092012939"
S3_BUCKET="jrf-task-ocr-931092012939-ap-southeast-2"
OCR_API_ID="o0dqnexpsg"
OCR_API_URL="https://o0dqnexpsg.execute-api.ap-southeast-2.amazonaws.com/prod"
ALLOWED_ORIGIN="${ALLOWED_ORIGIN:-*}"

PROCESSOR_FN="jrf-task-extraction-processor"
RETRIEVAL_FN="jrf-task-extraction-retrieval"
ROLE_NAME="jrf-task-extraction-role"

JOBS_TABLE="jrf-task-extraction-Jobs"
RESULTS_TABLE="jrf-task-extraction-Results"

echo "=== Step 1: DynamoDB tables ==="

aws dynamodb create-table \
  --table-name "$JOBS_TABLE" \
  --attribute-definitions AttributeName=job_id,AttributeType=S \
  --key-schema AttributeName=job_id,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  --region "$REGION" 2>/dev/null && echo "Created $JOBS_TABLE" || echo "$JOBS_TABLE already exists"

aws dynamodb update-time-to-live \
  --table-name "$JOBS_TABLE" \
  --time-to-live-specification "Enabled=true,AttributeName=ttl" \
  --region "$REGION" 2>/dev/null || true

aws dynamodb create-table \
  --table-name "$RESULTS_TABLE" \
  --attribute-definitions \
    AttributeName=document_id,AttributeType=S \
    AttributeName=job_id,AttributeType=S \
  --key-schema \
    AttributeName=document_id,KeyType=HASH \
    AttributeName=job_id,KeyType=RANGE \
  --billing-mode PAY_PER_REQUEST \
  --region "$REGION" 2>/dev/null && echo "Created $RESULTS_TABLE" || echo "$RESULTS_TABLE already exists"

echo "=== Step 2: IAM role ==="

TRUST_POLICY='{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {"Service": "lambda.amazonaws.com"},
    "Action": "sts:AssumeRole"
  }]
}'

ROLE_ARN=$(aws iam create-role \
  --role-name "$ROLE_NAME" \
  --assume-role-policy-document "$TRUST_POLICY" \
  --region "$REGION" \
  --query 'Role.Arn' --output text 2>/dev/null) \
  || ROLE_ARN=$(aws iam get-role --role-name "$ROLE_NAME" --query 'Role.Arn' --output text)

echo "Role ARN: $ROLE_ARN"

aws iam attach-role-policy \
  --role-name "$ROLE_NAME" \
  --policy-arn "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole" 2>/dev/null || true

aws iam put-role-policy \
  --role-name "$ROLE_NAME" \
  --policy-name "jrf-task-extraction-permissions" \
  --policy-document "{
    \"Version\": \"2012-10-17\",
    \"Statement\": [
      {
        \"Effect\": \"Allow\",
        \"Action\": [\"dynamodb:GetItem\",\"dynamodb:PutItem\",\"dynamodb:UpdateItem\",\"dynamodb:Query\",\"dynamodb:Scan\",\"dynamodb:DeleteItem\"],
        \"Resource\": [
          \"arn:aws:dynamodb:$REGION:$ACCOUNT:table/jrf-task-extraction-*\"
        ]
      },
      {
        \"Effect\": \"Allow\",
        \"Action\": [\"dynamodb:GetItem\",\"dynamodb:Scan\"],
        \"Resource\": [
          \"arn:aws:dynamodb:$REGION:$ACCOUNT:table/jrf-task-ocr-DocumentOCR\",
          \"arn:aws:dynamodb:$REGION:$ACCOUNT:table/jrf-task-data-EntityTaxonomy\"
        ]
      },
      {
        \"Effect\": \"Allow\",
        \"Action\": [\"s3:GetObject\"],
        \"Resource\": [\"arn:aws:s3:::$S3_BUCKET/processed/*\"]
      },
      {
        \"Effect\": \"Allow\",
        \"Action\": [\"s3:DeleteObject\"],
        \"Resource\": [\"arn:aws:s3:::$S3_BUCKET/jrf-task/extractions/_state/*\"]
      },
      {
        \"Effect\": \"Allow\",
        \"Action\": [\"s3:GetObject\",\"s3:PutObject\",\"s3:ListBucket\"],
        \"Resource\": [
          \"arn:aws:s3:::$S3_BUCKET\",
          \"arn:aws:s3:::$S3_BUCKET/jrf-task/*\"
        ]
      },
      {
        \"Effect\": \"Allow\",
        \"Action\": [\"bedrock:InvokeModel\"],
        \"Resource\": [
          \"arn:aws:bedrock:$REGION::foundation-model/*\",
          \"arn:aws:bedrock:us-east-1::foundation-model/*\",
          \"arn:aws:bedrock:us-east-2::foundation-model/*\",
          \"arn:aws:bedrock:us-west-2::foundation-model/*\",
          \"arn:aws:bedrock:us-east-1:$ACCOUNT:inference-profile/us.anthropic.*\",
          \"arn:aws:bedrock:$REGION:$ACCOUNT:inference-profile/global.amazon.nova-2-lite-v1:0\",
          \"arn:aws:bedrock:::foundation-model/amazon.nova-2-lite-v1:0\"
        ]
      },
      {
        \"Effect\": \"Allow\",
        \"Action\": [\"lambda:InvokeFunction\"],
        \"Resource\": [\"arn:aws:lambda:$REGION:$ACCOUNT:function:jrf-task-extraction-*\"]
      }
    ]
  }"

echo "Waiting 10s for IAM propagation..."
sleep 10

echo "=== Step 3: Package Lambda functions ==="

cd "$(dirname "$0")/../backend"

mkdir -p dist && rm -f dist/processor.zip dist/retrieval.zip
zip -q dist/processor.zip \
  lambda_extraction_processor.py \
  extraction_chunker.py \
  extraction_models.py \
  extraction_pipeline.py \
  extraction_themes.py

zip -q dist/retrieval.zip \
  lambda_extraction_retrieval.py

echo "=== Step 4: Deploy Lambda functions ==="

ENV_PROCESSOR="Variables={
  JOBS_TABLE=$JOBS_TABLE,
  RESULTS_TABLE=$RESULTS_TABLE,
  S3_BUCKET=$S3_BUCKET,
  OCR_API_BASE_URL=$OCR_API_URL,
  DOCUMENTS_TABLE=jrf-task-ocr-DocumentOCR,
  TAXONOMY_TABLE=jrf-task-data-EntityTaxonomy,
  THEME_SOURCE=builtin,
  MAX_CHUNK_CHARS=14000,
  EXTRACTION_MAX_CONCURRENCY=4,
  ALLOWED_ORIGIN=$ALLOWED_ORIGIN
}"

ENV_RETRIEVAL="Variables={
  JOBS_TABLE=$JOBS_TABLE,
  RESULTS_TABLE=$RESULTS_TABLE,
  S3_BUCKET=$S3_BUCKET,
  ALLOWED_ORIGIN=$ALLOWED_ORIGIN
}"

for FN in "$PROCESSOR_FN" "$RETRIEVAL_FN"; do
  if aws lambda get-function --function-name "$FN" --region "$REGION" &>/dev/null; then
    echo "Updating $FN..."
    CONFIG_ARGS=()
    case "$FN" in
      *processor*)
        ZIP="dist/processor.zip"
        HANDLER="lambda_extraction_processor.lambda_handler"
        ENV="$ENV_PROCESSOR"
        CONFIG_ARGS=(--memory-size 3008 --timeout 900)
        ;;
      *retrieval*) ZIP="dist/retrieval.zip"; HANDLER="lambda_extraction_retrieval.lambda_handler"; ENV="$ENV_RETRIEVAL" ;;
    esac
    aws lambda update-function-code \
      --function-name "$FN" \
      --zip-file "fileb://$ZIP" \
      --region "$REGION" --output text --query 'FunctionArn'
    aws lambda update-function-configuration \
      --function-name "$FN" \
      --environment "$ENV" \
      "${CONFIG_ARGS[@]}" \
      --region "$REGION" --output text --query 'FunctionArn'
  else
    echo "Creating $FN..."
    case "$FN" in
      *processor*) ZIP="dist/processor.zip"; HANDLER="lambda_extraction_processor.lambda_handler"; ENV="$ENV_PROCESSOR"; MEM=3008; TIMEOUT=900 ;;
      *retrieval*) ZIP="dist/retrieval.zip"; HANDLER="lambda_extraction_retrieval.lambda_handler"; ENV="$ENV_RETRIEVAL"; MEM=256; TIMEOUT=30 ;;
    esac
    aws lambda create-function \
      --function-name "$FN" \
      --runtime python3.12 \
      --role "$ROLE_ARN" \
      --handler "$HANDLER" \
      --zip-file "fileb://$ZIP" \
      --memory-size "$MEM" \
      --timeout "$TIMEOUT" \
      --environment "$ENV" \
      --region "$REGION" \
      --output text --query 'FunctionArn'
  fi
done

# The worker continues long jobs itself; AWS must not re-run a failed or timed-out
# async invocation (that used to triple Bedrock cost on large documents).
aws lambda put-function-event-invoke-config \
  --function-name "$PROCESSOR_FN" \
  --maximum-retry-attempts 0 \
  --region "$REGION" --output text --query 'FunctionArn' || true

echo "=== Step 5: API Gateway routes on existing jrf-task-ocr-api ==="

# Get Lambda ARNs
PROCESSOR_ARN=$(aws lambda get-function --function-name "$PROCESSOR_FN" --region "$REGION" --query 'Configuration.FunctionArn' --output text)
RETRIEVAL_ARN=$(aws lambda get-function --function-name "$RETRIEVAL_FN" --region "$REGION" --query 'Configuration.FunctionArn' --output text)

# Create integrations
PROC_INT=$(aws apigatewayv2 create-integration \
  --api-id "$OCR_API_ID" \
  --integration-type AWS_PROXY \
  --integration-uri "$PROCESSOR_ARN" \
  --payload-format-version "2.0" \
  --region "$REGION" \
  --query 'IntegrationId' --output text)

RETR_INT=$(aws apigatewayv2 create-integration \
  --api-id "$OCR_API_ID" \
  --integration-type AWS_PROXY \
  --integration-uri "$RETRIEVAL_ARN" \
  --payload-format-version "2.0" \
  --region "$REGION" \
  --query 'IntegrationId' --output text)

echo "Integrations: PROC=$PROC_INT RETR=$RETR_INT"

# Add routes
declare -A ROUTES=(
  ["POST /api/extraction/process"]="$PROC_INT"
  ["GET /api/extraction/models"]="$PROC_INT"
  ["GET /api/extraction/health"]="$RETR_INT"
  ["GET /api/extraction/jobs/{job_id}"]="$RETR_INT"
  ["GET /api/extraction/results/{document_id}"]="$RETR_INT"
  ["GET /api/extraction/results/{document_id}/{job_id}"]="$RETR_INT"
  ["GET /api/extraction/compare/{document_id}"]="$RETR_INT"
  ["GET /api/extraction/documents"]="$PROC_INT"
  ["POST /api/extraction/chat"]="$PROC_INT"
  ["GET /api/extraction/evaluation"]="$PROC_INT"
  ["GET /api/extraction/evaluation/{proxy+}"]="$PROC_INT"
  ["POST /api/extraction/evaluation/{proxy+}"]="$PROC_INT"
)

for ROUTE_KEY in "${!ROUTES[@]}"; do
  INT_ID="${ROUTES[$ROUTE_KEY]}"
  aws apigatewayv2 create-route \
    --api-id "$OCR_API_ID" \
    --route-key "$ROUTE_KEY" \
    --target "integrations/$INT_ID" \
    --region "$REGION" \
    --output text --query 'RouteId' 2>/dev/null && echo "Route: $ROUTE_KEY" || echo "Route exists: $ROUTE_KEY"
done

# Lambda invoke permissions
for FN_ARN in "$PROCESSOR_ARN" "$RETRIEVAL_ARN"; do
  FN_NAME=$(basename "$FN_ARN")
  aws lambda add-permission \
    --function-name "$FN_NAME" \
    --statement-id "apigw-invoke-$(date +%s)" \
    --action lambda:InvokeFunction \
    --principal apigateway.amazonaws.com \
    --source-arn "arn:aws:execute-api:$REGION:$ACCOUNT:$OCR_API_ID/*/*" \
    --region "$REGION" 2>/dev/null || true
done

# Deploy to prod stage
aws apigatewayv2 create-deployment \
  --api-id "$OCR_API_ID" \
  --stage-name "prod" \
  --region "$REGION" \
  --output text --query 'DeploymentId'

echo ""
echo "=== Deployment complete ==="
echo "API base: $OCR_API_URL"
echo "New routes:"
echo "  POST $OCR_API_URL/api/extraction/process"
echo "  GET  $OCR_API_URL/api/extraction/models"
echo "  GET  $OCR_API_URL/api/extraction/jobs/{job_id}"
echo "  GET  $OCR_API_URL/api/extraction/results/{document_id}"
echo "  GET  $OCR_API_URL/api/extraction/results/{document_id}/{job_id}"
echo "  GET  $OCR_API_URL/api/extraction/compare/{document_id}"
echo "  GET  $OCR_API_URL/api/extraction/documents"
echo "  POST $OCR_API_URL/api/extraction/chat"
echo "  GET  $OCR_API_URL/api/extraction/health"
