@echo off
chcp 65001 >nul
rem Hancut: make .hancut files open with Hancut on double-click
set "EXE=%~dp0Hancut.exe"
if not exist "%EXE%" set "EXE=%~dp0한컷.exe"
reg add "HKCU\Software\Classes\.hancut" /ve /d "Hancut.Project" /f >nul
reg add "HKCU\Software\Classes\Hancut.Project" /ve /d "Hancut Project" /f >nul
reg add "HKCU\Software\Classes\Hancut.Project\DefaultIcon" /ve /d "\"%EXE%\",0" /f >nul
reg add "HKCU\Software\Classes\Hancut.Project\shell\open\command" /ve /d "\"%EXE%\" \"%%1\"" /f >nul
echo Done. .hancut files now open with Hancut.
pause
