@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  SafeWay School — локальный запуск
echo  Открой в браузере: http://localhost:5500
echo  Для телефона в той же Wi-Fi сети нужен адрес ПК, не file://
echo  Остановка: Ctrl+C
echo.
where py >nul 2>&1 && (
  py -m http.server 5500
  goto :eof
)
where python >nul 2>&1 && (
  python -m http.server 5500
  goto :eof
)
where npx >nul 2>&1 && (
  npx --yes serve -l 5500 .
  goto :eof
)
echo Не найден Python или Node.js.
echo Установи Python с python.org или открой папку через Live Server в Cursor/VS Code.
pause
