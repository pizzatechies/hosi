# Clicks through the installer like a person would, and takes a picture of every page. For throwaway computers only.
param([Parameter(Mandatory)][string]$Setup, [string]$To = 'pictures')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
$null = New-Item -ItemType Directory -Force $To; $To = (Resolve-Path $To).Path; $i = 0
function Picture($name) {
  Start-Sleep -Milliseconds 900; $script:i++
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $p = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  [System.Drawing.Graphics]::FromImage($p).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $p.Save("$To\$($script:i)-$name.png"); Write-Host "picture $name"
}
function Find-Button($names, $seconds) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) {
    foreach ($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition)) {
      if ($w.Current.Name -notlike '*Hospital System*') { continue }
      foreach ($b in $w.FindAll('Descendants', (New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::ControlTypeProperty), ([System.Windows.Automation.ControlType]::Button)))) {
        if (($names -contains ($b.Current.Name -replace '[&<>\s]', '')) -and $b.Current.IsEnabled) { return $b }
      }
    }
    Start-Sleep -Milliseconds 500
  }
  throw "No button $names"
}
function Press($button) { $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
$p = Start-Process $Setup -PassThru
$b = Find-Button @('Next') 60; Picture 'welcome'; Press $b
$b = Find-Button @('Install') 30; Picture 'choices'; Press $b
Start-Sleep 12; Picture 'installing'
$b = Find-Button @('Finish') 400; Picture 'finish'; Press $b
Start-Sleep 15; Picture 'opened'
