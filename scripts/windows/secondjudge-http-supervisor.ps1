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

$existingListener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($existingListener) {
  Write-Log "port $Port already served by another instance; supervisor exiting"
  exit 0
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

$env:SECONDJUDGE_PROVIDER = $Provider
$env:SECONDJUDGE_MCP_MODEL = $Model
$env:SECONDJUDGE_MCP_TRANSPORT = 'http'
$env:HOST = $BindHost
$env:PORT = [string]$Port
if ($env:NODE_OPTIONS -notmatch '(^|\s)--use-system-ca(\s|$)') {
  $env:NODE_OPTIONS = ((@($env:NODE_OPTIONS, '--use-system-ca') | Where-Object { $_ }) -join ' ').Trim()
}

$quotedEntry = '"' + $EntryPath + '"'
$restartDelay = [Math]::Max(1, $RestartDelaySeconds)

Write-Log "supervisor started (host=$BindHost port=$Port provider=$Provider model=$Model restart=${restartDelay}s)"

while ($true) {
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
