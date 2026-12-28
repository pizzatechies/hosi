# Installs, uses, breaks, repairs, updates and removes the hospital system on a throwaway Windows computer.
# Never run this on a computer that holds real records.
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = 'Stop'
$prog = "$env:ProgramFiles\Hospital System"; $data = "$env:ProgramData\Hospital System"
if (Test-Path $data) { throw "This computer already has a hospital system in $data" }
$n = 0; $bad = 0
function Check([string]$what, [scriptblock]$test) {
  $t = Get-Date; $why = ''; try { $r = & $test } catch { $r = $false; $why = "$_" }
  $script:n++; if (-not $r) { $script:bad++ }
  Write-Host ("{0} {1,2}  {2}  ({3:n1}s) {4}" -f $(if ($r) { 'ok    ' } else { 'FAILED' }), $script:n, $what, ((Get-Date) - $t).TotalSeconds, $why)
}
function Until([int]$seconds, [scriptblock]$test) { $end = (Get-Date).AddSeconds($seconds); while ((Get-Date) -lt $end) { try { $r = & $test; if ($r) { return $r } } catch { }; Start-Sleep -Milliseconds 700 }; return $false }
function Setting($k) { ((Get-Content "$data\settings.env") -match "^$k=")[0].Split('=', 2)[1] }
function Install { $p = Start-Process $Setup '/S' -PassThru; if (-not $p.WaitForExit(400000)) { throw 'The installer did not finish' }; $p.ExitCode }
function Tool { $o = & "$prog\tool.cmd" @args 2>&1 | Out-String; Write-Host $o; $o }

Check 'installs silently' { (Install) -eq 0 }
$port = Setting PORT; $url = "http://localhost:$port"; $h = @{ 'x-hosi' = '1' }
function Up { Invoke-RestMethod "$url/api/public" -TimeoutSec 3 }
function Post($path, $body) { Invoke-RestMethod "$url/api$path" -Method Post -Headers $h -WebSession $web -ContentType 'application/json' -Body ($body | ConvertTo-Json) }
function Patients { (Invoke-RestMethod "$url/api/patients" -Headers $h -WebSession $web).total }
Check 'answers, and asks to be set up' { (Up).needs_setup }
Check 'serves the pages, with the Pizza Technologies script bundle' { (Invoke-WebRequest $url -UseBasicParsing).Content -match '<script' }
Check 'runs under the limited service account' { (schtasks /query /tn 'Hospital System' /xml | Out-String) -match 'S-1-5-19' -and @(Get-CimInstance Win32_Process -Filter "name='postgres.exe'" | Where-Object { $_.ExecutablePath -like "$prog*" } | ForEach-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User } | Where-Object { $_ -ne 'LOCAL SERVICE' }).Count -eq 0 }
Check 'uses the Microsoft runtime it brought along' { $m = Get-Process postgres | Where-Object Path -like "$prog*" | Select-Object -First 1 | ForEach-Object Modules | Where-Object ModuleName -eq 'VCRUNTIME140.dll'; $m.FileName -like "$prog*" }
Check 'ordinary users cannot open patient data' { $who = (Get-Acl $data).Access.IdentityReference.Value; Write-Host ($who -join ', '); $who.Count -eq 3 -and -not ($who -match 'Users|Everyone|Authenticated') }
Check 'the database only listens on this computer' { @(Get-NetTCPConnection -State Listen -LocalPort (Setting DB_PORT) | Where-Object LocalAddress -ne '127.0.0.1').Count -eq 0 }
Check 'the firewall opens the web port to private networks only' { $r = Get-NetFirewallRule -DisplayName 'Hospital System'; "$($r.Profile)" -notmatch 'Public|Any' -and ($r | Get-NetFirewallPortFilter).LocalPort -eq $port }
Check 'start menu and desktop icons are there' { (Test-Path "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Hospital System\Try the demo.lnk") -and (Test-Path "$env:PUBLIC\Desktop\Hospital System.lnk") }
Check 'the desktop icon opens it' { $p = Start-Process "$prog\Hospital System.exe" -PassThru; $p.WaitForExit(60000) -and $p.ExitCode -eq 0 }

$web = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$form = @{ hospital = 'Test Hospital'; branch = 'Main'; size = 'hospital'; full_name = 'Ann Boss'; username = 'ann'; password = 'correct-horse-9' }
$far = $h + @{ 'x-forwarded-for' = '192.168.1.50' }
Check 'asks other devices for the setup code' { (Invoke-RestMethod "$url/api/public" -Headers $far).needs_code -and (Invoke-WebRequest "$url/api/setup" -Method Post -Headers $far -ContentType 'application/json' -Body ($form | ConvertTo-Json) -SkipHttpErrorCheck).StatusCode -eq 403 }
Check 'creates the administrator on this computer without a code' { -not (Up).needs_code -and (Post '/setup' $form).ok }
Check 'registers a patient' { (Post '/patients' @{ first_name = 'First'; last_name = 'Patient'; sex = 'female'; dob = '1990-01-01' }).mrn }
Check 'comes back by itself after everything is killed, with the patient' {
  Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like "$prog*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  if (Until 2 { Up }) { throw 'It was not killed' }
  (Until 120 { Up }) -and (Patients) -eq 1 }
Check 'makes a backup by hand' { (Tool backup) -match 'Saved' }
$copy = (Get-ChildItem "$data\backups\hospital-*.dump" | Select-Object -Last 1).FullName
Check 'registers a second patient' { $null = Post '/patients' @{ first_name = 'Second'; last_name = 'Person'; sex = 'male'; dob = '1985-05-05' }; (Patients) -eq 2 }
Check 'goes back to the backup' { ((Tool restore $copy) -match 'Restored 1 patients') -and (Until 60 { Up }) -and (Patients) -eq 1 }
Check 'refuses a file that is not a backup' { (Tool restore "$env:windir\win.ini") -match 'not a backup' }
Check 'installing again keeps records and settings' { $before = Get-Content "$data\settings.env" -Raw; (Install) -eq 0 -and (Get-Content "$data\settings.env" -Raw) -eq $before -and (Up).name -eq 'Test Hospital' -and (Patients) -eq 1 }
Check 'resets a password' { $o = Tool password ann; $new = [regex]::Match($o, 'New password for ann: (\S+)').Groups[1].Value; (Post '/auth/login' @{ username = 'ann'; password = $new }) }
Check 'reports its state' { (Tool status) -match 'is running' }
Check 'the demo opens beside it' { $p = Start-Process cmd.exe "/c `"`"$prog\demo.cmd`"`"" -PassThru -WindowStyle Minimized; $ok = Until 150 { (Invoke-RestMethod 'http://localhost:3100/api/public' -TimeoutSec 3).demo }; taskkill /t /f /pid $p.Id | Out-Null; $ok }
Check 'uninstalls, and keeps the records' { $p = Start-Process "$prog\Uninstall.exe" '/S' -PassThru -Wait; (Until 120 { -not (Test-Path "$prog\node.exe") -and -not (Test-Path "$prog\Uninstall.exe") }) -and (Test-Path "$data\database\PG_VERSION") -and -not (Until 2 { Up }) -and -not (Get-NetFirewallRule -DisplayName 'Hospital System' -ErrorAction SilentlyContinue) }
Check 'installing once more finds the records again' { (Install) -eq 0 -and (Until 60 { Up }).name -eq 'Test Hospital' }
if ($bad) { throw "$bad of $n checks failed" }
Write-Host "`nAll $n checks passed on $((Get-CimInstance Win32_OperatingSystem).Caption)"
