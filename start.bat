@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo  SafeWay School — локальный запуск
echo  Открой в браузере: http://127.0.0.1:5755/map.html
echo  Кабинет и письмо работают и дома, и на демонстрации: нужен интернет.
echo  Остановка: Ctrl+C
echo.
where node >nul 2>&1 && (
  node tools/map-server.mjs
  goto :eof
)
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
