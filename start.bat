@echo off
rem KinePilot one-click start (Windows). Needs Python 3.10+ and Node.js 20+.
cd /d "%~dp0"
set PY=python
where py >nul 2>&1 && set PY=py
%PY% -m pip install -q -r requirements.txt || goto :fail
%PY% seed_demo.py || goto :fail
start "KinePilot API :8000" %PY% server.py
cd frontend
call npm ci || goto :fail
call npm run build || goto :fail
start "KinePilot UI :3000" cmd /k npm start
timeout /t 6 >nul
start "" http://localhost:3000
echo KinePilot is running. Close the two new windows to stop it.
exit /b 0
:fail
echo Setup failed. See the message above.
exit /b 1
