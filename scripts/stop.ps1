<#
.SYNOPSIS
  Stops AbsolvID and deletes the kind cluster with everything in it (videos, database).
#>
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot

if (-not (Get-Command kind -ErrorAction SilentlyContinue) -and $env:LOCALAPPDATA) {
  $kind = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet" -Filter kind.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($kind) { $env:PATH = "$($kind.DirectoryName);$env:PATH" }
}

# Workloads first: their pods hold the volumes, and the pvc-protection
# finalizer would otherwise block terraform destroy.
Write-Host '==> Deleting workloads' -ForegroundColor Cyan
kubectl delete -f (Join-Path $root 'k8s') --ignore-not-found --wait=true

Write-Host '==> Destroying volumes, config, namespace and the kind cluster' -ForegroundColor Cyan
Push-Location (Join-Path $root 'terraform')
terraform destroy -auto-approve -input=false
$code = $LASTEXITCODE
Pop-Location
if ($code -ne 0) { Write-Host "terraform destroy failed (exit $code)" -ForegroundColor Red; exit $code }
Write-Host 'Stopped. Everything was deleted.' -ForegroundColor Green
