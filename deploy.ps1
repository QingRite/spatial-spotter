param(
    [string]$ProjectId = "",
    [string]$ServiceName = "smart-rack",
    [string]$Region = "asia-southeast1",
    [string]$GeminiModel = "gemini-3.8-flash",
    [string]$GeminiFallbackModels = "gemini-4-hydrogen,gemini-3.5-flash-lite",
    [string]$NtfyTopic = ""
)

$ErrorActionPreference = "Stop"

if (-not $ProjectId) {
    $ProjectId = (gcloud config get-value project 2>$null).Trim()
}

if (-not $ProjectId) {
    Write-Error "No GCP Project ID specified. Pass -ProjectId <YOUR_GCP_PROJECT_ID> or run 'gcloud config set project <ID>'."
    exit 1
}

$ModelAsset = Join-Path $PSScriptRoot "backend\assets\models\pose_landmarker_heavy.task"
if (-not (Test-Path $ModelAsset)) {
    Write-Warning "pose_landmarker_heavy.task not found locally. Running setup_assets.py first..."
    & "$PSScriptRoot\.venv\Scripts\python.exe" "$PSScriptRoot\backend\scripts\setup_assets.py"
}

if (-not $NtfyTopic -and $env:NTFY_TOPIC) {
    $NtfyTopic = $env:NTFY_TOPIC
}

# Use gcloud's ^|^ custom delimiter so commas inside GEMINI_FALLBACK_MODELS aren't split
$EnvPairs = @(
    "GEMINI_MODEL=$GeminiModel",
    "GEMINI_FALLBACK_MODELS=$GeminiFallbackModels"
)
if ($NtfyTopic) {
    $EnvPairs += "NTFY_TOPIC=$NtfyTopic"
}
$EnvVarsArg = "^|^" + ($EnvPairs -join "|")

Write-Host "Deploying $ServiceName to Cloud Run ($Region) in project $ProjectId..." -ForegroundColor Cyan

gcloud run deploy $ServiceName `
    --project=$ProjectId `
    --source=. `
    --region=$Region `
    --min-instances=1 `
    --max-instances=1 `
    --cpu=4 `
    --memory=8Gi `
    --no-cpu-throttling `
    --timeout=3600 `
    --session-affinity `
    --allow-unauthenticated `
    --set-env-vars="$EnvVarsArg" `
    --set-secrets="GEMINI_API_KEY=gemini-key:latest"

if ($LASTEXITCODE -ne 0) {
    Write-Error "Cloud Run deployment failed with exit code $LASTEXITCODE."
    exit $LASTEXITCODE
}

Write-Host "Deployment complete!" -ForegroundColor Green
