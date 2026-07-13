param(
  [string]$WorkspacePath = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
  [string]$TaskName = 'Minisoft AI Fleet Node Collector',
  [int]$IntervalMinutes = 1
)

$ErrorActionPreference = 'Stop'
if ($IntervalMinutes -lt 1) { throw 'IntervalMinutes must be at least 1.' }

$python = (Get-Command python -ErrorAction Stop).Source
$collector = Join-Path $WorkspacePath 'scripts\fleet_node_collector.py'
if (-not (Test-Path $collector)) { throw "Collector not found: $collector" }

$quotedCollector = '"' + $collector + '"'
$action = New-ScheduledTaskAction `
  -Execute $python `
  -Argument "$quotedCollector --node-id ice --quiet" `
  -WorkingDirectory $WorkspacePath
$trigger = New-ScheduledTaskTrigger `
  -Once `
  -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes)
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 2)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description 'Writes a secret-safe Ice Fleet snapshot with resources and scheduler summaries.' `
  -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
[pscustomobject]@{
  taskName = $TaskName
  state = (Get-ScheduledTask -TaskName $TaskName).State.ToString()
  lastRunTime = $info.LastRunTime
  nextRunTime = $info.NextRunTime
  lastTaskResult = $info.LastTaskResult
  snapshot = Join-Path $HOME '.hermes\fleet\nodes\ice.json'
} | ConvertTo-Json
