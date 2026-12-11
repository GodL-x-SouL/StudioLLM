@echo off
REM Local preview. vLLM does not run on Windows; use --demo to explore the UI.
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Creating virtual environment...
  python -m venv .venv || goto :error
  .venv\Scripts\python.exe -m pip install --quiet --upgrade pip || goto :error
)
.venv\Scripts\python.exe -c "import fastapi, uvicorn, httpx, huggingface_hub" >nul 2>nul
if errorlevel 1 (
  echo Installing dependencies...
  .venv\Scripts\python.exe -m pip install --quiet -r requirements.txt || goto :error
)
.venv\Scripts\python.exe -m studio --demo --open %*
exit /b 0
:error
echo Setup failed.
exit /b 1
