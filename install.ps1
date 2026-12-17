# Install hxo on Windows from its GitHub releases:
#
#   irm https://github.com/xo-lang/hxo/releases/latest/download/install.ps1 | iex
#   & ([scriptblock]::Create((irm .../install.ps1))) -Channel dev      the latest commit's build
#   & ([scriptblock]::Create((irm .../install.ps1))) -Version v0.4.0   one release
#   ... -NoSetup                                                       skip the first-run questions
#
# It puts hxo.exe in %LOCALAPPDATA%\Programs\hxo (a folder you own, so hxo can
# update itself there) and adds that folder to your user PATH when it is not
# there yet. The binary's SHA-256 must match the release manifest; later
# updates also check the manifest's signature (hxo update). Remove with
# hxo uninstall. The Bash tool runs commands in Git Bash when Git for Windows
# is installed (https://git-scm.com/download/win), else in PowerShell.
param(
  [ValidateSet("stable", "dev")][string]$Channel = "stable",
  [string]$Version = "",
  [switch]$NoSetup
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$Repo = if ($env:HXO_REPO) { $env:HXO_REPO } else { "xo-lang/hxo" }
# HXO_UPDATE_URL: another releases URL (a mirror, a test server), as hxo update reads it.
$Base = if ($env:HXO_UPDATE_URL) { $env:HXO_UPDATE_URL.TrimEnd("/") } else { "https://github.com/$Repo/releases" }
$Dir = Join-Path $env:LOCALAPPDATA "Programs\hxo"
if ($env:HXO_NO_SETUP) { $NoSetup = $true }

function Fail($msg) { Write-Error "hxo install: $msg"; exit 1 }

$arch = switch ($env:PROCESSOR_ARCHITECTURE) {
  "AMD64" { "amd64" }
  "ARM64" { "arm64" }
  default { Fail "no hxo build for $($env:PROCESSOR_ARCHITECTURE) yet (amd64 and arm64)" }
}
$Plat = "windows-$arch"

$ManUrl = if ($Version) { "$Base/download/$Version/manifest-stable.json" }
  elseif ($Channel -eq "dev") { "$Base/download/dev/manifest-dev.json" }
  else { "$Base/latest/download/manifest-stable.json" }

try { $Man = Invoke-RestMethod -Uri $ManUrl } catch { Fail "could not download $ManUrl" }
$Entry = $Man.files.$Plat
if (-not $Entry -or -not $Entry.name -or -not $Entry.sha256) { Fail "release $($Man.version) has no build for $Plat" }

Write-Host "Downloading hxo $($Man.version) for $Plat..."
$Tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("hxo-install-" + [guid]::NewGuid().ToString("N") + ".exe")
try {
  Invoke-WebRequest -Uri "$Base/download/$($Man.tag)/$($Entry.name)" -OutFile $Tmp -UseBasicParsing
} catch { Fail "could not download $($Entry.name)" }
$Got = (Get-FileHash -Algorithm SHA256 -Path $Tmp).Hash.ToLower()
if ($Got -ne $Entry.sha256.ToLower()) {
  Remove-Item -Force $Tmp
  Fail "the download's SHA-256 ($Got) does not match the release manifest ($($Entry.sha256)): not installed"
}

New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$Exe = Join-Path $Dir "hxo.exe"
# A running hxo.exe cannot be overwritten, but it can be renamed: the old one
# moves aside (hxo.exe.prev) and the new one takes its name.
if (Test-Path $Exe) {
  Remove-Item -Force -ErrorAction SilentlyContinue "$Exe.prev"
  Move-Item -Force $Exe "$Exe.prev"
}
Move-Item -Force $Tmp $Exe
$ver = try { & $Exe --version 2>$null } catch { "hxo $($Man.version)" }
Write-Host "Installed $ver at $Exe"

# The folder in the user PATH: when it is not, it is added (new terminals see it).
$NewTerminal = $false
$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
$parts = @()
# @(...): one entry would otherwise be a string, and + would glue the paths together.
if ($UserPath) { $parts = @($UserPath.Split(";") | Where-Object { $_ -ne "" }) }
if (-not ($parts | Where-Object { $_.TrimEnd("\") -ieq $Dir })) {
  [Environment]::SetEnvironmentVariable("Path", ((@($parts) + @($Dir)) -join ";"), "User")
  Write-Host "Added $Dir to your user PATH."
  $NewTerminal = $true
}
if (-not (($env:Path.Split(";")) | Where-Object { $_.TrimEnd("\") -ieq $Dir })) { $env:Path = "$env:Path;$Dir" }

# Other copies earlier in PATH run instead of this one: removing them is up to you.
foreach ($d in $env:Path.Split(";")) {
  if (-not $d) { continue }
  if ($d.TrimEnd("\") -ieq $Dir) { break }
  $other = Join-Path $d "hxo.exe"
  if (Test-Path $other -PathType Leaf) {
    Write-Host "Note: $other comes first in PATH, so 'hxo' runs that one. Remove it to use this one."
  }
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "Note: Git for Windows is not installed. hxo works without it, but its Bash tool then runs PowerShell; with Git it runs Git Bash, as on macOS and Linux: https://git-scm.com/download/win"
}

# First run on this computer: the setup questions.
$Cfg = Join-Path $env:USERPROFILE ".hxo\config.json"
if (-not $NoSetup -and -not (Test-Path $Cfg) -and [Environment]::UserInteractive) {
  Write-Host ""
  & $Exe setup
  if ($LASTEXITCODE -ne 0) { Write-Host "Setup did not finish: run hxo setup to answer again." }
}

Write-Host ""
if ($NewTerminal) { Write-Host "Open a new terminal, then run: hxo" } else { Write-Host "Run: hxo" }
