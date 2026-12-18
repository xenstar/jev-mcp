#requires -Version 5.1
# Pure decision helpers shared by the Windows installer, supervisor, and tests.

function Get-SecondJudgePackageRoot {
  param([string]$ScriptRoot)
  return Split-Path -Parent (Split-Path -Parent $ScriptRoot)
}

function Get-SecondJudgeEntryCandidates {
  param(
    [string]$PackageRoot = '',
    [string]$NpmGlobalRoot = '',
    [string]$AppDataRoot = ''
  )
  $candidates = New-Object System.Collections.Generic.List[string]
  if ($PackageRoot) {
    $candidates.Add((Join-Path $PackageRoot 'dist\index.js'))
  }
  if ($NpmGlobalRoot) {
    $candidates.Add((Join-Path $NpmGlobalRoot 'secondjudge-mcp\dist\index.js'))
  }
  if ($AppDataRoot) {
    $candidates.Add((Join-Path $AppDataRoot 'npm\node_modules\secondjudge-mcp\dist\index.js'))
  }
  return @($candidates | Select-Object -Unique)
}

function Select-SecondJudgeEntryPath {
  param([string[]]$Candidates)
  foreach ($candidate in @($Candidates)) {
    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
      return $candidate
    }
  }
  return $null
}

function Test-SecondJudgeUseSystemCa {
  param([string]$NodeVersion)
  if ($NodeVersion -notmatch '^v?(\d+)\.(\d+)\.(\d+)') { return $false }
  $major = [int]$Matches[1]
  $minor = [int]$Matches[2]
  if ($major -ge 24) { return $true }
  if ($major -eq 23) { return $minor -ge 3 }
  if ($major -eq 22) { return $minor -ge 15 }
  return $false
}

function Test-SecondJudgeHealthPayload {
  param(
    [string]$Body,
    [string]$ExpectedVersion
  )
  if (-not $Body -or -not $ExpectedVersion) { return $false }
  try {
    $payload = $Body | ConvertFrom-Json -ErrorAction Stop
    return ($payload.service -eq 'secondjudge-mcp' -and $payload.version -eq $ExpectedVersion)
  } catch {
    return $false
  }
}

function Get-SecondJudgeBusyPortDelay {
  param(
    [int]$CurrentSeconds = 5,
    [int]$MaxSeconds = 60
  )
  $current = [Math]::Max(1, $CurrentSeconds)
  $maximum = [Math]::Max($current, $MaxSeconds)
  return [int][Math]::Min($maximum, $current * 2)
}

function Get-SecondJudgeStartDecision {
  param(
    [bool]$ListenerExists,
    [bool]$ListenerOwned,
    [bool]$HealthCurrent
  )
  if (-not $ListenerExists) { return 'StartNew' }
  if ($ListenerOwned) { return 'RestartOwned' }
  if ($HealthCurrent) { return 'KeepExternal' }
  return 'FailConflict'
}
