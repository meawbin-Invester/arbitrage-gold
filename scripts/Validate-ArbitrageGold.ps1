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

    throw "Python 3.11+ was not found."
}

$ScriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Split-Path -Parent $ScriptRoot
$Python = Resolve-Python $ProjectRoot

Set-Location -LiteralPath $ProjectRoot

Write-Host "Checking Python syntax..."
& $Python.Command @($Python.PrefixArgs + @("-m", "py_compile", "app.py"))

$NodeCommand = Get-Command node -ErrorAction SilentlyContinue
if ($NodeCommand) {
    Write-Host "Checking JavaScript syntax..."
    & $NodeCommand.Source --check static\app.js
} else {
    Write-Host "Node.js not found; skipping JavaScript syntax check."
}

Write-Host "Checking JSON files..."
& $Python.Command @($Python.PrefixArgs + @("-m", "json.tool", "config.json")) | Out-Null
& $Python.Command @($Python.PrefixArgs + @("-m", "json.tool", "config.example.json")) | Out-Null

Write-Host "Validation complete."
