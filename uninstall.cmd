@echo off
rem Restores the unmodified game. Close PolyTrack first.
if not exist "%~dp0..\resources\app.asar.original" (echo No backup found. & pause & exit /b 1)
copy /y "%~dp0..\resources\app.asar.original" "%~dp0..\resources\app.asar" >nul && echo Original game restored.
pause
