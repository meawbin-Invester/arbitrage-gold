$ErrorActionPreference = "Stop"

function Test-PythonExe {
    param([string]$Path)

    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) {
        return $false
    }

    try {
        $output = & $Path --version 2>&1
        return $LASTEXITCODE -eq 0 -and (($output -join "`n") -match "Python 3\.")
    } catch {
        return $false
    }
}

function Resolve-Python {
    param([string]$ProjectRoot)

    $VenvPython = Join-Path $ProjectRoot ".venv\Scripts\python.exe"
    if (Test-PythonExe $VenvPython) {
        return @{ Command = $VenvPython; PrefixArgs = @() }
    }

    if ($env:PYTHON -and (Test-PythonExe $env:PYTHON)) {
        return @{ Command = $env:PYTHON; PrefixArgs = @() }
    }

    $PyCommand = Get-Command py -ErrorAction SilentlyContinue
    if ($PyCommand) {
        $output = & $PyCommand.Source -3 --version 2>&1
        if ($LASTEXITCODE -eq 0 -and (($output -join "`n") -match "Python 3\.")) {
            return @{ Command = $PyCommand.Source; PrefixArgs = @("-3") }
        }
    }

    $PythonCommand = Get-Command python -ErrorAction SilentlyContinue
    if ($PythonCommand -and (Test-PythonExe $PythonCommand.Source)) {
        return @{ Command = $PythonCommand.Source; PrefixArgs = @() }
    }

    $BundledPython = "C:\Users\USER\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
    if (Test-PythonExe $BundledPython) {
        return @{ Command = $BundledPython; PrefixArgs = @() }
    }

    throw "Python 3.11+ was not found. Install Python, then run scripts\Install-ArbitrageGold.ps1."
}

$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Resolve-Python $ProjectRoot

Set-Location -LiteralPath $ProjectRoot

$Url = "http://127.0.0.1:8765"
Start-Job -ScriptBlock {
    param($OpenUrl)
    Start-Sleep -Seconds 2
    Start-Process $OpenUrl
} -ArgumentList $Url | Out-Null

Write-Host "Starting Arbitrage Gold..."
Write-Host "Dashboard: $Url"
Write-Host "Data folder: $ProjectRoot\data"
Write-Host "Press Ctrl+C to stop."

& $Python.Command @($Python.PrefixArgs + @((Join-Path $ProjectRoot "app.py")))
