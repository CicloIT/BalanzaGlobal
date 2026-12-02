@echo off
rem Reinicia el servicio del agente.
rem Doble clic: pide permisos de administrador y deja la ventana abierta al terminar.
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -Verb RunAs -FilePath '%~f0'"
  exit /b
)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0reiniciar-agente.ps1" %*
echo.
echo ------------------------------------------------------------
echo  Fin. Revisar arriba si dice OK / Listo (verde) o ERROR (rojo).
echo ------------------------------------------------------------
pause
