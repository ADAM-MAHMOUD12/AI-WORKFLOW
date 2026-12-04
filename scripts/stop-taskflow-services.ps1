$ErrorActionPreference = "Stop"

$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..")).TrimEnd("\")
$backendPython = Join-Path $root "backend\.venv\Scripts\python.exe"
$viteEntry = Join-Path $root "node_modules\vite\bin\vite.js"
$spaServer = Join-Path $root "scripts\serve-spa.py"
$distDirectory = Join-Path $root "dist"
$processes = @(Get-CimInstance Win32_Process)
$matched = @($processes | Where-Object {
    ($_.ExecutablePath -and
        [string]::Equals($_.ExecutablePath, $backendPython, [System.StringComparison]::OrdinalIgnoreCase) -and
        $_.CommandLine -match "-m\s+uvicorn\s+main:app") -or
    ($_.CommandLine -and
        (($_.CommandLine.IndexOf($viteEntry, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
            $_.CommandLine -match "vite\.js.+\bpreview\b") -or
         ($_.CommandLine.IndexOf($spaServer, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
            $_.CommandLine.IndexOf($distDirectory, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)))
})

$targetIds = [System.Collections.Generic.HashSet[int]]::new()
foreach ($process in $matched) {
    [void]$targetIds.Add([int]$process.ProcessId)
}

$changed = $true
while ($changed) {
    $changed = $false
    foreach ($process in $processes) {
        if ($targetIds.Contains([int]$process.ParentProcessId) -and
            $targetIds.Add([int]$process.ProcessId)) {
            $changed = $true
        }
    }
}

function Get-ProcessDepth([int]$ProcessId) {
    $depth = 0
    $currentId = $ProcessId
    while ($depth -lt 100) {
        $parent = $processes | Where-Object { $_.ProcessId -eq $currentId } | Select-Object -First 1
        if (-not $parent -or -not $targetIds.Contains([int]$parent.ParentProcessId)) {
            break
        }
        $currentId = [int]$parent.ParentProcessId
        $depth++
    }
    return $depth
}

$orderedIds = @($targetIds | Sort-Object { Get-ProcessDepth $_ } -Descending)
foreach ($processId in $orderedIds) {
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if ($process) {
        Write-Output "Stopping stale TaskFlow service process $processId ($($process.ProcessName))."
        $stopErrors = @()
        Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue -ErrorVariable stopErrors
        Wait-Process -Id $processId -Timeout 3 -ErrorAction SilentlyContinue
        if (Get-Process -Id $processId -ErrorAction SilentlyContinue) {
            $reason = if ($stopErrors.Count -gt 0) { $stopErrors[0].Exception.Message } else { "The process is still running." }
            Write-Output "Could not stop TaskFlow service process $processId ($reason). Leaving it untouched; the launcher will choose free ports."
        }
    }
}
