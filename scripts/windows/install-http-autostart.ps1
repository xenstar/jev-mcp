#requires -Version 5.1
<#
.SYNOPSIS
  Registers a Windows logon Scheduled Task that starts the shared Second Judge
  HTTP MCP server after a configurable delay, and keeps it running.
.DESCRIPTION
  Copies secondjudge-http-supervisor.ps1 into a per-user install directory,
  registers an AtLogOn Scheduled Task for the current user (default delay:
  120 seconds so boot settles), and optionally starts it immediately.
  Credentials are read from the user environment at runtime; no secrets are
  written to the task, scripts, or logs.
#>
[CmdletBinding()]
param(
  [string]$TaskName = 'SecondJudge-HttpMCP',
  [ValidateRange(1, 65535)][int]$Port = 8080,
  [string]$BindHost = '127.0.0.1',
  [ValidateRange(0, 3600)][int]$DelaySeconds = 120,
  [string]$Provider = 'openrouter',
  [string]$Model = 'jev-1.16.0',
  [string]$NodePath = '',
  [string]$EntryPath = '',
  [string]$InstallDir = '',
  [switch]$StartNow,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$helpersPath = Join-Path $PSScriptRoot 'secondjudge-windows-helpers.ps1'
if (-not (Test-Path -LiteralPath $helpersPath)) {
  throw "Windows helper script not found next to installer: $helpersPath"
}
. $helpersPath

if (-not $InstallDir) {
  $InstallDir = Join-Path $env:LOCALAPPDATA 'secondjudge-mcp\http'
}

function Get-PersistedEnv([string]$Name) {
  foreach ($scope in @('User', 'Machine')) {
    $value = [Environment]::GetEnvironmentVariable($Name, $scope)
    if ($value) { return $value }
  }
  return $null
}

function ConvertTo-QuotedArgument([string]$Value) {
  if ($Value -match '"') { throw "Argument contains a double quote: $Value" }
  return '"' + $Value + '"'
}

if ($Uninstall) {
  $existing = Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue
  if (-not $existing) {
    Write-Host "Scheduled task '$TaskName' is not registered."
    return
  }
  try { Stop-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue } catch { }
  Unregister-ScheduledTask -TaskName $TaskName -TaskPath '\' -Confirm:$false
  Write-Host "Removed scheduled task '$TaskName'. If a server process is still listening on port $Port, stop it separately."
  Write-Host "Installed files and logs remain under $InstallDir."
  return
}

if (-not $NodePath) {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if ($nodeCmd) { $NodePath = $nodeCmd.Source }
}
if (-not $NodePath -or -not (Test-Path -LiteralPath $NodePath)) {
  throw 'Node.js was not found. Install Node.js 22+ or pass -NodePath.'
}
$nodeVersion = (& $NodePath --version 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $nodeVersion) {
  throw "Could not run Node.js at $NodePath."
}
$nodeMajor = [int](($nodeVersion -replace '^v', '') -split '\.')[0]
if ($nodeMajor -lt 22) {
  throw "Node.js 22+ is required; found $nodeVersion at $NodePath."
}

if (-not $EntryPath) {
  $npmGlobalRoot = ''
  try {
    $npmCmd = Get-Command npm -ErrorAction SilentlyContinue
    if ($npmCmd) {
      $npmGlobalRoot = (& $npmCmd.Source root -g 2>$null | Select-Object -First 1)
    }
  } catch { }
  # The package that owns this installer wins. The npm global root is next.
  # Never search abandoned local-copy directories implicitly.
  $packageRoot = Get-SecondJudgePackageRoot -ScriptRoot $PSScriptRoot
  $candidates = Get-SecondJudgeEntryCandidates -PackageRoot $packageRoot -NpmGlobalRoot $npmGlobalRoot -AppDataRoot $env:APPDATA
  $EntryPath = Select-SecondJudgeEntryPath -Candidates $candidates
}
if (-not $EntryPath -or -not (Test-Path -LiteralPath $EntryPath)) {
  throw 'secondjudge-mcp entry point was not found. Install secondjudge-mcp (for example npm install -g secondjudge-mcp@latest) or pass -EntryPath.'
}
$entryPackageRoot = Split-Path -Parent (Split-Path -Parent $EntryPath)
$entryPackageJson = Join-Path $entryPackageRoot 'package.json'
if (-not (Test-Path -LiteralPath $entryPackageJson)) {
  throw "secondjudge-mcp package metadata was not found next to $EntryPath"
}
$expectedVersion = (Get-Content -Raw -LiteralPath $entryPackageJson | ConvertFrom-Json).version
if (-not $expectedVersion) { throw "Could not read the secondjudge-mcp version from $entryPackageJson" }

$providerKey = $Provider.ToLowerInvariant()
$missing = @()
switch ($providerKey) {
  'openrouter' {
    if (-not (Get-PersistedEnv 'OPENROUTER_API_KEY')) { $missing += 'OPENROUTER_API_KEY' }
  }
  'typesafe' {
    if (-not (Get-PersistedEnv 'TYPESAFE_API_KEY')) { $missing += 'TYPESAFE_API_KEY' }
  }
  'cloudflare' {
    if (-not ((Get-PersistedEnv 'SECONDJUDGE_CLOUDFLARE_API_TOKEN') -or (Get-PersistedEnv 'CLOUDFLARE_API_TOKEN'))) {
      $missing += 'CLOUDFLARE_API_TOKEN (or SECONDJUDGE_CLOUDFLARE_API_TOKEN)'
    }
    if (-not (Get-PersistedEnv 'CLOUDFLARE_ACCOUNT_ID')) { $missing += 'CLOUDFLARE_ACCOUNT_ID' }
  }
  'vercel' {
    if (-not (Get-PersistedEnv 'AI_GATEWAY_API_KEY')) { $missing += 'AI_GATEWAY_API_KEY' }
  }
  'openai-decisions' {
    foreach ($name in @('SECONDJUDGE_API_KEY', 'SECONDJUDGE_API_BASE_URL')) {
      if (-not (Get-PersistedEnv $name)) { $missing += $name }
    }
  }
  'compatible' {
    foreach ($name in @('SECONDJUDGE_API_KEY', 'SECONDJUDGE_API_BASE_URL')) {
      if (-not (Get-PersistedEnv $name)) { $missing += $name }
    }
  }
}
if ($missing.Count -gt 0) {
  throw "Missing user or machine environment variable(s) for provider '$providerKey': $($missing -join ', '). Set them in your user environment first; the logon task reads credentials at runtime from that environment."
}

foreach ($pair in @(
    @('TaskName', $TaskName),
    @('BindHost', $BindHost),
    @('Provider', $Provider),
    @('Model', $Model)
  )) {
  if ($pair[1] -match '[\r\n"]') { throw "Invalid character in -$($pair[0])." }
}

$supervisorSource = Join-Path $PSScriptRoot 'secondjudge-http-supervisor.ps1'
if (-not (Test-Path -LiteralPath $supervisorSource)) {
  throw "Supervisor script not found next to installer: $supervisorSource"
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$supervisorPath = Join-Path $InstallDir 'supervisor.ps1'
Copy-Item -LiteralPath $supervisorSource -Destination $supervisorPath -Force
Copy-Item -LiteralPath $helpersPath -Destination (Join-Path $InstallDir 'secondjudge-windows-helpers.ps1') -Force
$logDir = Join-Path $InstallDir 'logs'

$user = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }

$actionArguments = @(
  '-NoProfile',
  '-NonInteractive',
  '-WindowStyle', 'Hidden',
  '-ExecutionPolicy', 'Bypass',
  '-File', (ConvertTo-QuotedArgument $supervisorPath),
  '-EntryPath', (ConvertTo-QuotedArgument $EntryPath),
  '-NodePath', (ConvertTo-QuotedArgument $NodePath),
  '-Port', [string]$Port,
  '-BindHost', (ConvertTo-QuotedArgument $BindHost),
  '-Provider', (ConvertTo-QuotedArgument $Provider),
  '-Model', (ConvertTo-QuotedArgument $Model),
  '-LogDir', (ConvertTo-QuotedArgument $logDir)
) -join ' '

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $actionArguments -WorkingDirectory $InstallDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
if ($DelaySeconds -gt 0) {
  if (($DelaySeconds % 60) -eq 0) {
    $trigger.Delay = ('PT{0}M' -f [int]($DelaySeconds / 60))
  } else {
    $trigger.Delay = ('PT{0}S' -f $DelaySeconds)
  }
}
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5)

Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal -Force `
  -Description 'Starts and supervises the shared Second Judge HTTP MCP server on loopback after logon.' | Out-Null

Write-Host "Registered scheduled task '$TaskName' for $user (logon delay: ${DelaySeconds}s)."
Write-Host "Supervisor: $supervisorPath"
Write-Host "Server: http://${BindHost}:${Port}/mcp (health: http://${BindHost}:${Port}/health)"
Write-Host "Logs: $logDir"

$healthHost = if ($BindHost -eq '0.0.0.0' -or $BindHost -eq '::') { '127.0.0.1' } else { $BindHost }
$healthUrl = "http://${healthHost}:${Port}/health"

function Get-SecondJudgeHealthBody([string]$Url) {
  try {
    $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
    if ($response.StatusCode -eq 200) { return [string]$response.Content }
  } catch { }
  return $null
}

function Test-ListenerOwnedBySupervisor($Listener, [string]$SupervisorPath) {
  try {
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($Listener.OwningProcess)" -ErrorAction Stop
    if (-not $process -or -not $process.ParentProcessId) { return $false }
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId = $($process.ParentProcessId)" -ErrorAction Stop
    return [bool]($parent.CommandLine -and $parent.CommandLine.ToLowerInvariant().Contains($SupervisorPath.ToLowerInvariant()))
  } catch {
    return $false
  }
}

if ($StartNow) {
  $listener = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1)
  $listenerExists = $listener.Count -gt 0
  $listenerOwned = $false
  $healthCurrent = $false
  if ($listenerExists) {
    $listenerOwned = Test-ListenerOwnedBySupervisor -Listener $listener[0] -SupervisorPath $supervisorPath
    if (-not $listenerOwned) {
      $body = Get-SecondJudgeHealthBody $healthUrl
      $healthCurrent = Test-SecondJudgeHealthPayload -Body $body -ExpectedVersion $expectedVersion
    }
  }
  $decision = Get-SecondJudgeStartDecision -ListenerExists $listenerExists -ListenerOwned $listenerOwned -HealthCurrent $healthCurrent
  if ($decision -eq 'FailConflict') {
    throw "Port $Port is already served by PID $($listener[0].OwningProcess), but it is not the current Second Judge $expectedVersion managed by this task. Nothing was started. Stop that process or choose another -Port."
  }
  if ($decision -eq 'RestartOwned') {
    try { Stop-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue } catch { }
    $ownedPid = [int]$listener[0].OwningProcess
    if (Get-Process -Id $ownedPid -ErrorAction SilentlyContinue) {
      Stop-Process -Id $ownedPid -Force -ErrorAction Stop
    }
    $freeDeadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $freeDeadline -and (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
      Start-Sleep -Milliseconds 500
    }
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
      throw "The previous managed server did not release port $Port. See logs in $logDir."
    }
  }

  if ($decision -ne 'KeepExternal') {
    Start-ScheduledTask -TaskName $TaskName -TaskPath '\'
  }
  $deadline = (Get-Date).AddSeconds(30)
  $healthy = $false
  $lastBody = $null
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $lastBody = Get-SecondJudgeHealthBody $healthUrl
    if (Test-SecondJudgeHealthPayload -Body $lastBody -ExpectedVersion $expectedVersion) {
      $healthy = $true
      break
    }
  }
  if (-not $healthy) {
    $observed = if ($lastBody) { $lastBody.Trim() } else { 'no HTTP 200 response' }
    throw "Second Judge $expectedVersion could not be verified at $healthUrl (observed: $observed). See logs in $logDir."
  }
  if ($decision -eq 'KeepExternal') {
    Write-Host "Verified external Second Judge $expectedVersion at $healthUrl; the logon task was updated but not started."
  } else {
    Write-Host "Verified Second Judge $expectedVersion at $healthUrl"
  }
}
