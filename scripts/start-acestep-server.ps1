# 一键启动本机 ACE-Step 1.5 API 服务（127.0.0.1:8001）
# 用法：powershell -ExecutionPolicy Bypass -File scripts/start-acestep-server.ps1
# 或：npm run ace:serve
$ErrorActionPreference = 'Stop'

$AceDir = if ($env:ACESTEP_DIR) { $env:ACESTEP_DIR } else { 'D:\ace-music-skill' }
if (-not (Test-Path (Join-Path $AceDir '.venv\Scripts\python.exe'))) {
  Write-Host "[ace] 未找到 ACE-Step 虚拟环境：$AceDir\.venv"
  Write-Host "[ace] 请设置环境变量 ACESTEP_DIR 指向 ACE-Step 目录后重试。"
  exit 1
}

$env:PYTHONPATH = $AceDir
$env:ACESTEP_INIT_LLM = 'true'

Write-Host "[ace] 启动 API 服务：http://127.0.0.1:8001（Ctrl+C 停止）"
Set-Location $AceDir
& (Join-Path $AceDir '.venv\Scripts\python.exe') 'acestep\api_server.py' --host 127.0.0.1 --port 8001 --lm-model-path acestep-5Hz-lm-0.6B
