$ports = 5173, 4179
$ids = foreach ($port in $ports) {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess
}
foreach ($id in ($ids | Sort-Object -Unique)) {
  Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
}
