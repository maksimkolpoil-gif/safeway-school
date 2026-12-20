param(
  [Parameter(Mandatory = $true)][string]$To,
  [Parameter(Mandatory = $true)][string]$Code
)
$ErrorActionPreference = "Stop"
$outlook = New-Object -ComObject Outlook.Application
$mail = $outlook.CreateItem(0)
$mail.To = $To
$mail.Subject = "Код SafeWay"
$mail.Body = "Код подтверждения: $Code`r`n`r`nВведите эти 4 цифры в SafeWay. Так проверяется, что вы не робот.`r`nКод действует 1 час."
$mail.Send()
