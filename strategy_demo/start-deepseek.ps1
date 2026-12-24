param(
    [string]$BaseUrl = 'https://api.site/v1',
    [string]$Model = 'deepseek-flash'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$pythonPath = Join-Path $repoRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $pythonPath)) {
    throw 'Project Python environment not found: .venv\Scripts\python.exe'
}

$previousKey = $env:SMART_HOME_LLM_API_KEY
$previousBaseUrl = $env:SMART_HOME_LLM_BASE_URL
$previousModel = $env:SMART_HOME_LLM_MODEL
Push-Location -LiteralPath $repoRoot
try {
    if ([string]::IsNullOrWhiteSpace($previousKey)) {
        $secureKey = Read-Host 'API key' -AsSecureString
        $credential = [pscredential]::new('smart-home', $secureKey)
        $env:SMART_HOME_LLM_API_KEY = $credential.GetNetworkCredential().Password
        if ([string]::IsNullOrWhiteSpace($env:SMART_HOME_LLM_API_KEY)) {
            throw 'An API key is required to enable DeepSeek.'
        }
    }
    $env:SMART_HOME_LLM_BASE_URL = $BaseUrl.Trim().TrimEnd('/') -replace '/chat/completions$', ''
    $env:SMART_HOME_LLM_MODEL = $Model.Trim()
    & $pythonPath -m uvicorn strategy_demo.app:app --host 127.0.0.1 --port 8080
    if ($LASTEXITCODE -ne 0) {
        throw "Uvicorn exited with code $LASTEXITCODE."
    }
}
finally {
    $env:SMART_HOME_LLM_API_KEY = $previousKey
    $env:SMART_HOME_LLM_BASE_URL = $previousBaseUrl
    $env:SMART_HOME_LLM_MODEL = $previousModel
    Pop-Location
}
