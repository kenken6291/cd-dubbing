@echo off
rem CD Dubbing Kobo - Audio CD burner launcher (v1.1.0)
rem Put this file and cd-burn.ps1 in the same folder, then double-click.
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0cd-burn.ps1" %*
