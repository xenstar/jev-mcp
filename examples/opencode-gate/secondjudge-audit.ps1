param([int]$Days = 7)
$file = Join-Path $env:USERPROFILE ".config\opencode\secondjudge-audit.jsonl"
if (-not (Test-Path $file)) { Write-Output "No audit log yet: $file"; exit 0 }
$since = (Get-Date).AddDays(-$Days)
$rows = Get-Content $file | ForEach-Object { try { $_ | ConvertFrom-Json } catch {} } | Where-Object { $_.ts -and ([datetime]$_.ts) -ge $since }
$idle = $rows | Where-Object { $_.type -eq "session_idle" }
$judge = $rows | Where-Object { $_.type -eq "judge_call" }
$blocked = $rows | Where-Object { $_.type -eq "blocked" }
Write-Output ("Last {0} days: {1} session ends, {2} judge calls, {3} blocked Done transitions" -f $Days, @($idle).Count, @($judge).Count, @($blocked).Count)
$unjudged = @($idle | Where-Object { $_.unjudged })
Write-Output ("Session ends with dirty changes and no secondjudge_* call since: {0}" -f $unjudged.Count)
if (@($idle).Count -gt 0) {
  $rate = [math]::Round(100 * $unjudged.Count / @($idle).Count, 1)
  Write-Output ("Unjudged rate: {0}%" -f $rate)
}
Write-Output "--- recent unjudged sessions ---"
$unjudged | Select-Object -Last 10 | ForEach-Object { "{0}  {1}  calls={2}" -f $_.ts, $_.sessionID, $_.judgeCalls }

# Task Guard outcome summary (offline, counts only).
$guardReport = Join-Path $PSScriptRoot "task-guard-report.js"
if ((Test-Path $guardReport) -and (Get-Command node -ErrorAction SilentlyContinue)) {
  & node $guardReport --file $file --since-days $Days
}
