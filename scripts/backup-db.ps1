#Requires -Version 5.1
<#
.SYNOPSIS
    Meridian HMS - PostgreSQL backup (guide task 9.x).

.DESCRIPTION
    Runs pg_dump against the DIRECT_DATABASE_URL over sslmode=require, writes a
    timestamped custom-format dump (no owner metadata) into BACKUP_DIR, then
    prunes dumps older than BACKUP_RETENTION_DAYS. Intended for a Windows
    Task Scheduler job (native Windows, no containers - ADR-015).

    Config is read from hms-backend/.env unless overridden by parameters:

      DIRECT_DATABASE_URL   postgresql://USER:PASS@HOST:PORT/DB[?...]
      DATABASE_SSL          true -> append sslmode=require (mandatory in prod)
      PSQL_BIN              absolute path to psql.exe; pg_dump.exe is expected
                            in the same directory
      BACKUP_DIR            relative to the repo root (default "..\backups")
      BACKUP_RETENTION_DAYS default 30

    The password travels via the PGPASSWORD environment variable and never on
    the command line. Passwords containing '@' in DIRECT_DATABASE_URL are not
    supported by the URL parser (the '@' terminates the authority part).

.EXAMPLE
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\backup-db.ps1

.EXAMPLE
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\backup-db.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$DatabaseUrl = "",
    [string]$BackupDir = "",
    [int]$RetentionDays = 0,
    [string]$PsqlBin = "",
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $repoRoot ".env"

function Read-EnvFileValue {
    param([string]$Path, [string]$Name)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    foreach ($line in Get-Content -LiteralPath $Path) {
        $t = $line.Trim()
        if ($t -eq "") { continue }
        if ($t.StartsWith("#")) { continue }
        if ($t -like "export *") { $t = $t.Substring(7).TrimStart() }
        $idx = $t.IndexOf("=")
        if ($idx -lt 1) { continue }
        if ($t.Substring(0, $idx).Trim() -ne $Name) { continue }
        $val = $t.Substring($idx + 1).Trim()
        if ($val.Length -ge 2 -and
            (($val[0] -eq '"' -and $val[$val.Length - 1] -eq '"') -or
             ($val[0] -eq "'" -and $val[$val.Length - 1] -eq "'"))) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        return $val
    }
    return $null
}

# Parameter wins over .env.
if (-not $DatabaseUrl) { $DatabaseUrl = Read-EnvFileValue -Path $envFile -Name "DIRECT_DATABASE_URL" }
if (-not $BackupDir)   { $BackupDir   = Read-EnvFileValue -Path $envFile -Name "BACKUP_DIR" }
if ($RetentionDays -le 0) {
    $rd = Read-EnvFileValue -Path $envFile -Name "BACKUP_RETENTION_DAYS"
    if ($rd) { $RetentionDays = [int]$rd }
}
if (-not $PsqlBin) { $PsqlBin = Read-EnvFileValue -Path $envFile -Name "PSQL_BIN" }

if (-not $DatabaseUrl) {
    throw "DIRECT_DATABASE_URL is not set. Fill hms-backend/.env or pass -DatabaseUrl."
}
if ($RetentionDays -le 0) { $RetentionDays = 30 }

$ssl = Read-EnvFileValue -Path $envFile -Name "DATABASE_SSL"
$sslmode = ""
if ($ssl -and @("true", "1", "yes", "on") -contains $ssl.ToLowerInvariant()) {
    $sslmode = "sslmode=require"
}

function Get-PgParts {
    param([string]$Url)
    # postgresql://[user[:pass]@]host[:port]/db[?params]
    $m = [regex]::Match(
        $Url,
        '^postgres(?:ql)?://(?:([^:@/]+)(?::([^@/]*))?@)?([^:/@]+)(?::(\d+))?/([^?]+)(?:\?(.*))?$'
    )
    if (-not $m.Success) {
        throw "Cannot parse DIRECT_DATABASE_URL (expected postgresql://user:pass@host:port/db[?params])."
    }
    return @{
        User     = [System.Uri]::UnescapeDataString($m.Groups[1].Value)
        Password = [System.Uri]::UnescapeDataString($m.Groups[2].Value)
        Host     = [System.Uri]::UnescapeDataString($m.Groups[3].Value)
        Port     = if ($m.Groups[4].Value) { $m.Groups[4].Value } else { "5432" }
        Db       = [System.Uri]::UnescapeDataString($m.Groups[5].Value)
    }
}
$db = Get-PgParts -Url $DatabaseUrl

# Locate pg_dump.exe: beside psql.exe (PSQL_BIN), else on PATH.
$pgDump = ""
if ($PsqlBin) {
    $pgDump = Join-Path (Split-Path -Parent $PsqlBin) "pg_dump.exe"
}
if (-not $pgDump -or -not (Test-Path -LiteralPath $pgDump)) {
    $cmd = Get-Command pg_dump -ErrorAction SilentlyContinue
    if ($cmd) { $pgDump = $cmd.Source }
}
if (-not $pgDump -or -not (Test-Path -LiteralPath $pgDump)) {
    throw "pg_dump.exe not found. Set PSQL_BIN (path to psql.exe) in hms-backend/.env or put pg_dump on PATH."
}

if (-not $BackupDir) { $BackupDir = "..\backups" }
if (-not [System.IO.Path]::IsPathRooted($BackupDir)) {
    $BackupDir = Join-Path $repoRoot $BackupDir
}
$BackupDir = [System.IO.Path]::GetFullPath($BackupDir)
if (-not (Test-Path -LiteralPath $BackupDir)) {
    New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}

$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$file = Join-Path $BackupDir ("meridian-hms_{0}.dump" -f $stamp)

# Connection string without the password - PGPASSWORD carries that.
$conn = "postgresql://{0}:{1}/{2}" -f $db.Host, $db.Port, $db.Db
if ($sslmode) { $conn = "{0}?{1}" -f $conn, $sslmode }

$pgArgs = @(
    "--format=custom",
    "--compress=6",
    "--no-owner",
    "--file=$file",
    "--username=$($db.User)",
    "--dbname=$conn"
)

if ($DryRun) {
    Write-Host "pg_dump (dry run):"
    Write-Host ("  {0}" -f $pgDump)
    Write-Host ("    {0}" -f ($pgArgs -join " "))
    Write-Host "  PGPASSWORD = <from DIRECT_DATABASE_URL>"
    Write-Host ("  sslmode    = {0}" -f $(if ($sslmode) { $sslmode } else { "(none - DATABASE_SSL unset)" }))
    Write-Host ("  retention  = {0} day(s) over {1}" -f $RetentionDays, $BackupDir)
    exit 0
}

Write-Host "Backing up to $file ..."
$prevPassword = $env:PGPASSWORD
try {
    if ($db.Password) { $env:PGPASSWORD = $db.Password }
    $output = & $pgDump @pgArgs 2>&1
    $rc = $LASTEXITCODE
}
finally {
    $env:PGPASSWORD = $prevPassword
}
if ($rc -ne 0) {
    throw "pg_dump exited with code {0}. {1}" -f $rc, (($output | Select-Object -Last 5) -join "`n")
}

$size = (Get-Item -LiteralPath $file).Length
Write-Host ("Backup complete: {0} ({1:N1} MiB)." -f $file, ($size / 1MB))

# Retention: prune dumps older than BACKUP_RETENTION_DAYS.
$cutoff = (Get-Date).AddDays(-$RetentionDays)
$old = @(Get-ChildItem -LiteralPath $BackupDir -Filter "meridian-hms_*.dump" -File |
    Where-Object { $_.LastWriteTime -lt $cutoff })
foreach ($f in $old) {
    Remove-Item -LiteralPath $f.FullName -Force
}
if ($old.Count -gt 0) {
    Write-Host ("Pruned {0} dump(s) older than {1} day(s)." -f $old.Count, $RetentionDays)
}