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

function Resolve-PythonForVenv {
    param([string]$ProjectRoot)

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

    throw "Python 3.11+ was not found. Install Python and try again."
}

$ScriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Split-Path -Parent $ScriptRoot
$VenvDir = Join-Path $ProjectRoot ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"

Set-Location -LiteralPath $ProjectRoot

if (-not (Test-PythonExe $VenvPython)) {
    $Python = Resolve-PythonForVenv $ProjectRoot
    & $Python.Command @($Python.PrefixArgs + @("-m", "venv", $VenvDir))
}

& $VenvPython -m pip install --upgrade pip
& $VenvPython -m pip install -r (Join-Path $ProjectRoot "requirements.txt")

$EnvPath = Join-Path $ProjectRoot ".env"
$EnvExamplePath = Join-Path $ProjectRoot ".env.example"
if (-not (Test-Path -LiteralPath $EnvPath) -and (Test-Path -LiteralPath $EnvExamplePath)) {
    Copy-Item -LiteralPath $EnvExamplePath -Destination $EnvPath
    Write-Host "Created .env from .env.example. Edit it with your MT5 credentials before running."
}

Write-Host "Install complete."
Write-Host "Run: .\Start-ArbitrageGold.ps1"
