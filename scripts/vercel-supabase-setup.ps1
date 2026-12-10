# One-time production setup: stores the Supabase secrets in Vercel, creates the database tables in Supabase and
# creates the first Super Administrator. Run from the project folder after `vercel link`:
#
#   powershell -ExecutionPolicy Bypass -File scripts\vercel-supabase-setup.ps1
#
# Secrets are typed at hidden prompts and go straight to Vercel (as Sensitive variables) and to PHP for the
# migration. They are never written to a file or shown on screen. Safe to run again: values are overwritten and
# migrations that already ran are skipped.

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

function Read-Secret([string]$Prompt) {
    $s = Read-Host -Prompt $Prompt -AsSecureString
    $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function Set-VercelSecret([string]$Name, [string]$Value) {
    $Value | vercel env add $Name --environment production --sensitive --force | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not save $Name in Vercel." }
    Write-Host "  saved $Name" -ForegroundColor Green
}

if (-not (Test-Path .vercel\project.json)) { throw 'This folder is not linked to a Vercel project. Run: vercel link' }
vercel whoami | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Sign in first: vercel login' }

Write-Host ''
Write-Host 'Supabase: Project Settings -> Data API (project URL) and API Keys (service_role key);' -ForegroundColor Cyan
Write-Host 'Connect button -> connection strings, with your database password filled in.' -ForegroundColor Cyan
Write-Host ''
$supabaseUrl = (Read-Host -Prompt 'Supabase project URL (https://xxxx.supabase.co)').Trim().TrimEnd('/')
if ($supabaseUrl -notmatch '^https://[a-z0-9-]+\.supabase\.co$') { throw 'That does not look like a Supabase project URL.' }
$serviceKey = Read-Secret 'service_role key (hidden)'
$pooler = Read-Secret 'Transaction pooler connection string, port 6543 (hidden)'
$direct = Read-Secret 'Direct or Session pooler connection string, port 5432 (hidden)'
foreach ($c in @($pooler, $direct)) { if ($c -notmatch '^postgres(ql)?://') { throw 'Connection strings must start with postgresql://' } }
if ($pooler -notmatch ':6543/') { Write-Warning 'The Transaction pooler string normally uses port 6543.' }
if ($direct -match ':6543/') { throw 'Use the port 5432 string for the migration, not the 6543 pooler.' }

Write-Host ''
Write-Host 'Saving to Vercel (production, sensitive)...'
Set-VercelSecret 'SUPABASE_URL' $supabaseUrl
Set-VercelSecret 'SUPABASE_SERVICE_ROLE_KEY' $serviceKey
Set-VercelSecret 'DATABASE_URL' $pooler
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
Set-VercelSecret 'CRON_SECRET' (-join ($bytes | ForEach-Object { $_.ToString('x2') }))

Write-Host ''
Write-Host 'Creating the database tables in Supabase...'
$env:DATABASE_URL = $direct
$env:APP_ENV = 'production'
try {
    php bin/console.php migrate
    if ($LASTEXITCODE -ne 0) { throw 'Migration failed (see the message above).' }
    Write-Host ''
    $email = (Read-Host -Prompt 'Email for the first Super Administrator (leave empty to skip)').Trim()
    if ($email) {
        $name = (Read-Host -Prompt 'Their full name').Trim()
        $env:APP_ADMIN_PASSWORD = Read-Secret 'Their password: 8+ characters with letters and numbers (hidden)'
        php bin/console.php create-admin $email $name
        if ($LASTEXITCODE -ne 0) { throw 'Creating the administrator failed (see the message above).' }
    }
} finally {
    Remove-Item Env:DATABASE_URL, Env:APP_ENV, Env:APP_ADMIN_PASSWORD -ErrorAction SilentlyContinue
    $pooler = $direct = $serviceKey = $null
}

Write-Host ''
Write-Host 'Done. Tell Claude, or deploy with: vercel deploy --prod' -ForegroundColor Green
