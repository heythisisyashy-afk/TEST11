<#
.SYNOPSIS
  Keeps the live Cloudflare Pages frontend (https://restro-os.pages.dev) signed in / working from any device
  by tunneling this machine's API through a stable Cloudflare Worker URL.

.DESCRIPTION
  Architecture:
    browser (any device) -> https://restroos-api.<account>.workers.dev  (Cloudflare Worker proxy, fixed URL)
                          -> public HTTPS tunnel (random URL, kept alive by scripts\tunnel-agent.mjs)
                          -> RestroOS API on this machine (http://localhost:4000)

  What this script does:
    1. Starts the background tunnel agent (scripts\tunnel-agent.mjs) unless it is already running. The agent
       restarts the API if it stops, keeps a tunnel alive (Cloudflare quick tunnel when available, Serveo SSH
       otherwise) and repoints the Worker proxy at the new tunnel URL whenever it changes.
    2. Waits until the Worker URL reaches the API.
    3. Builds + deploys the PWA once if apps/web/.env.production does not yet point at the Worker URL.

  After the first deploy the frontend never has to be rebuilt again: the Worker URL is stable.
  Sign-in works on every device as long as this machine stays on and the agent keeps running.
  For a permanent setup host apps/api on a Node server with PostgreSQL instead (see docs/DEPLOYMENT.md).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\share-live.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\share-live.ps1 -Stop

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\share-live.ps1 -InstallStartup   # also start automatically at Windows logon
#>
param(
  [int]$ApiPort = 4000,
  [string]$ProjectName = 'restro-os',
  [string]$PagesOrigin = 'https://restro-os.pages.dev',
  [string]$WorkerUrl = 'https://restroos-api.heythisisyashy.workers.dev',
  [string]$AccountId = '5873b6561365e785324dc90d3c08cf24',
  [switch]$Stop,
  [switch]$InstallStartup,
  [switch]$UninstallStartup
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$tools = Join-Path $root 'tools'
New-Item -ItemType Directory -Force $tools | Out-Null
$WorkerUrl = $WorkerUrl.TrimEnd('/')

function Get-ApiListener {
  Get-NetTCPConnection -LocalPort $ApiPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
}

function Stop-Cloudflared {
  Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cloudflared.exe' } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

function Stop-SshTunnels {
  Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'ssh.exe' -and $_.CommandLine -and ($_.CommandLine -match 'serveo\.net')
  } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

function Stop-Agent {
  Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'node.exe' -and $_.CommandLine -and ($_.CommandLine -match 'tunnel-agent\.mjs')
  } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

function Get-AgentProcess {
  Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'node.exe' -and $_.CommandLine -and ($_.CommandLine -match 'tunnel-agent\.mjs')
  } | Select-Object -First 1
}

function Test-Worker {
  try {
    $r = Invoke-RestMethod -Uri "$WorkerUrl/health" -Headers @{ Accept = 'application/json' } -TimeoutSec 8
    return ($r.status -eq 'ok' -and $r.service -eq 'restro-api')
  } catch { return $false }
}

# --- Startup shortcut (optional) ------------------------------------------------------------------
$startupDir = [Environment]::GetFolderPath('Startup')
$startupLnk = Join-Path $startupDir 'RestroOS Live Tunnel.lnk'

if ($UninstallStartup) {
  if (Test-Path $startupLnk) { Remove-Item $startupLnk -Force; Write-Host 'Removed the Windows startup shortcut.' }
  else { Write-Host 'No startup shortcut was installed.' }
  if (-not $Stop) { return }
}

if ($InstallStartup) {
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($startupLnk)
  $shortcut.TargetPath = 'powershell.exe'
  $shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSScriptRoot\share-live.ps1`""
  $shortcut.WorkingDirectory = $root
  $shortcut.WindowStyle = 7
  $shortcut.Description = 'Keep the live RestroOS site connected to this machine (API + tunnel + Worker sync)'
  $shortcut.Save()
  Write-Host "Installed the startup shortcut: $startupLnk"
}

if ($Stop) {
  Stop-Agent
  Stop-Cloudflared
  Stop-SshTunnels
  $listener = Get-ApiListener
  if ($listener) { Stop-Process -Id $listener.OwningProcess -Force -ErrorAction SilentlyContinue }
  $stateFile = Join-Path $tools 'agent-state.json'
  if (Test-Path $stateFile) { Remove-Item $stateFile -Force -ErrorAction SilentlyContinue }
  Write-Host 'Stopped the tunnel agent, the tunnel and the local API. The hosted live site (Render API) is unaffected; only the local tunnel demo dataset is now offline.'
  return
}

# --- 1. Start the tunnel agent ----------------------------------------------------------------------
if (Get-AgentProcess) {
  Write-Host 'Tunnel agent is already running.'
} else {
  $env:RESTRO_API_PORT = "$ApiPort"
  $env:RESTRO_WORKER_URL = $WorkerUrl
  $env:CLOUDFLARE_ACCOUNT_ID = $AccountId
  Start-Process -FilePath 'node.exe' `
    -ArgumentList @((Join-Path $root 'scripts\tunnel-agent.mjs')) `
    -WorkingDirectory $root `
    -RedirectStandardOutput (Join-Path $tools 'agent.out.log') `
    -RedirectStandardError (Join-Path $tools 'agent.err.log') `
    -WindowStyle Hidden | Out-Null
  Write-Host 'Started the tunnel agent (tools\agent.log).'
}

# --- 2. Wait until the stable Worker URL reaches the API ---------------------------------------------
$live = $false
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Seconds 2
  if (Test-Worker) { $live = $true; break }
}
if (-not $live) {
  Write-Host "The Worker URL $WorkerUrl is not reaching the API yet. Check tools\agent.log and tools\api.err.log."
  throw 'The live API is not reachable through the Worker proxy.'
}
Write-Host "API is live through the Worker proxy: $WorkerUrl"

# --- 3. Point the PWA at the Worker URL (one-time; the URL never changes) -----------------------------
# Hosted guard: if apps/web/.env.production already points at a real hosted API (e.g. Render),
# never overwrite it with the PC-tunnel Worker URL. The live site must keep working with this
# machine shut down. Delete apps/web/.env.production to return to the tunnel demo mode.
$hostName = $WorkerUrl -replace '^https?://', ''
$envFile = Join-Path $root 'apps\web\.env.production'
$content = @(
  '# Generated by scripts/share-live.ps1: stable Cloudflare Worker proxy in front of the API.',
  '# The Worker forwards to the current tunnel, so this URL does not change between runs.',
  "VITE_API_URL=$WorkerUrl",
  "VITE_WS_URL=wss://$hostName"
) -join "`n"
$previous = if (Test-Path $envFile) { (Get-Content $envFile -Raw).Trim() } else { '' }
$hostedApi = ($previous -match 'VITE_API_URL=\S+') -and ($previous -notmatch [regex]::Escape($WorkerUrl))
if ($hostedApi) {
  Write-Host 'Hosted API detected in apps/web/.env.production — leaving the deployed PWA untouched.'
  Write-Host 'The live site keeps using the hosted API and does not depend on this machine.'
} elseif ($previous -ne $content) {
  Set-Content -Path $envFile -Value $content -Encoding ASCII
  Write-Host 'Deploying the PWA with the stable API origin...'
  $env:WRANGLER_HIDE_BANNER = 'true'
  $env:WRANGLER_SEND_METRICS = 'false'
  $env:CI = 'true'
  $env:CLOUDFLARE_ACCOUNT_ID = $AccountId
  & npm run deploy:web
  if ($LASTEXITCODE -ne 0) { throw 'Cloudflare Pages deploy failed.' }
  Write-Host 'Cloudflare usually serves the new bundle from the main URL within about a minute.'
} else {
  Write-Host 'The deployed PWA already points at the stable Worker URL.'
}

Write-Host ''
Write-Host "Live app     : $PagesOrigin/login  (open on phone or PC)"
Write-Host "Stable API   : $WorkerUrl/health"
Write-Host "Agent log    : $(Join-Path $tools 'agent.log')"
Write-Host 'Keep this machine on: sign-in works on every device while the agent keeps the tunnel + API running.'
Write-Host 'Stop everything with: powershell -ExecutionPolicy Bypass -File scripts\share-live.ps1 -Stop'
