# Windows PowerShell equivalent of scripts/setup.sh
Set-Location (Join-Path $PSScriptRoot "..")
if (Test-Path .env) { Write-Host ".env already exists; leaving it unchanged."; exit 0 }
function New-Secret { $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString("x2") }) }
$keys = "MASTER_KEY","SESSION_SECRET","BANK_SIM_SECRET","POSTGRES_PASSWORD"
$lines = Get-Content .env.example | ForEach-Object {
  $k = ($_ -split "=", 2)[0]
  if ($keys -contains $k) { "$k=$(New-Secret)" } else { $_ }
}
Set-Content -Path .env -Value $lines -Encoding ascii
Write-Host "Created .env with random secrets. Next: docker compose up --build"
