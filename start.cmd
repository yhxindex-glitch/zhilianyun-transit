@echo off
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
if not exist dist\index.html (
  if not exist node_modules\vite (
    call npm ci --no-audit --no-fund
    if errorlevel 1 goto fail
  )
  call npm run build
  if errorlevel 1 goto fail
)
python -B -c "import fastapi,uvicorn,cryptography,httpx,scipy,pydantic,openpyxl;from pydantic import ConfigDict;from scipy.optimize import milp" >nul 2>&1
if errorlevel 1 (
  python -m pip install -r requirements.txt
  if errorlevel 1 goto fail
)
python -B launch.py
if errorlevel 1 goto fail
exit /b 0
:fail
echo Transit failed to start. Check the logs above.
pause
exit /b 1
