#requires -Version 5.1
<#
.SYNOPSIS
  Supervises the shared stateless Second Judge HTTP MCP server on loopback.
.DESCRIPTION
  Starts secondjudge-mcp in HTTP mode, restarts it after crashes, refuses to
  double-bind the configured port, and keeps logs bounded. Installed and
  scheduled by install-http-autostart.ps1.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$EntryPath,
  [string]$NodePath = 'node.exe',
  [int]$Port = 8080,
  [string]$BindHost = '127.0.0.1',
  [string]$Provider = 'openrouter',
  [string]$Model = 'jev-1.16.0',
  [string]$LogDir = '',
  [int]$RestartDelaySeconds = 5,
  [long]$MaxLogBytes = 5242880
)

$ErrorActionPreference = 'Continue'
$helpersPath = Join-Path $PSScriptRoot 'secondjudge-windows-helpers.ps1'
if (-not (Test-Path -LiteralPath $helpersPath)) {
  [Console]::Error.WriteLine("FATAL helpers missing: $helpersPath")
  exit 1
}
. $helpersPath

if (-not $LogDir) {
  $LogDir = Join-Path $env:LOCALAPPDATA 'secondjudge-mcp\http\logs'
}
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir 'supervisor.log'

function Write-Log([string]$Message) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-ddTHH:mm:ss.fffK'), $Message
  try { Add-Content -LiteralPath $LogFile -Value $line -ErrorAction Stop } catch { }
}

if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt $MaxLogBytes)) {
  Move-Item -LiteralPath $LogFile -Destination ($LogFile + '.1') -Force -ErrorAction SilentlyContinue
}

if (-not (Test-Path -LiteralPath $NodePath)) {
  $resolvedNode = Get-Command $NodePath -ErrorAction SilentlyContinue
  if ($resolvedNode) { $NodePath = $resolvedNode.Source }
}
if (-not (Test-Path -LiteralPath $NodePath)) {
  Write-Log "FATAL node missing: $NodePath"
  exit 1
}
if (-not (Test-Path -LiteralPath $EntryPath)) {
  Write-Log "FATAL entry missing: $EntryPath"
  exit 1
}
if ($EntryPath -match '"') {
  Write-Log 'FATAL entry path contains a double quote'
  exit 1
}
$nodeVersion = (& $NodePath --version 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $nodeVersion) {
  Write-Log "FATAL could not run node at $NodePath"
  exit 1
}

$env:SECONDJUDGE_PROVIDER = $Provider
$env:SECONDJUDGE_MCP_MODEL = $Model
$env:SECONDJUDGE_MCP_TRANSPORT = 'http'
$env:HOST = $BindHost
$env:PORT = [string]$Port
if ((Test-SecondJudgeUseSystemCa -NodeVersion ([string]$nodeVersion)) -and $env:NODE_OPTIONS -notmatch '(^|\s)--use-system-ca(\s|$)') {
  $env:NODE_OPTIONS = ((@($env:NODE_OPTIONS, '--use-system-ca') | Where-Object { $_ }) -join ' ').Trim()
} elseif (-not (Test-SecondJudgeUseSystemCa -NodeVersion ([string]$nodeVersion))) {
  Write-Log "Node $nodeVersion does not support --use-system-ca; starting without that option"
}

$quotedEntry = '"' + $EntryPath + '"'
$restartDelay = [Math]::Max(1, $RestartDelaySeconds)
$busyDelay = $restartDelay

Write-Log "supervisor started (host=$BindHost port=$Port provider=$Provider model=$Model node=$nodeVersion restart=${restartDelay}s)"

while ($true) {
  $existingListener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if ($existingListener) {
    Write-Log "port $Port is busy; waiting ${busyDelay}s before checking again"
    Start-Sleep -Seconds $busyDelay
    $busyDelay = Get-SecondJudgeBusyPortDelay -CurrentSeconds $busyDelay -MaxSeconds 60
    continue
  }
  $busyDelay = $restartDelay
  $startedAt = Get-Date
  Write-Log "starting secondjudge-mcp http on ${BindHost}:${Port}"
  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
  $outLog = Join-Path $LogDir 'server.out.log'
  $errLog = Join-Path $LogDir 'server.err.log'
  try {
    $proc = Start-Process -FilePath $NodePath -ArgumentList @($quotedEntry, '--http') -NoNewWindow -PassThru `
      -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    $proc.WaitForExit()
    $code = $proc.ExitCode
  } catch {
    Write-Log ('failed to start server: ' + $_.Exception.Message)
    $code = -1
  }
  $uptime = [int]((Get-Date) - $startedAt).TotalSeconds
  Write-Log ("server exited code={0} uptime={1}s; restarting in {2}s" -f $code, $uptime, $restartDelay)
  Start-Sleep -Seconds $restartDelay
}
