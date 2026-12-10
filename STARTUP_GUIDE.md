# Cura — PowerShell Startup Commands

## First-Time Setup (Once)

```powershell
cd "C:\Users\Amogh B V\Documents\mlops\mllab"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python train.py
```

---

## Terminal 1 — Start FastAPI Server

```powershell
cd "C:\Users\Amogh B V\Documents\mlops\mllab"
.\.venv\Scripts\Activate.ps1
$env:ML_API_SECRET = "your-strong-random-secret"
uvicorn app:app --host 127.0.0.1 --port 8000
```

---

## Terminal 2 — Test Local API & Start HTTPS Tunnel

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8000/health" -Method Get

Invoke-RestMethod -Uri "http://127.0.0.1:8000/predict" -Method Post -ContentType "application/json" -Headers @{ "X-Cura-Secret" = "your-strong-random-secret" } -Body '{"subject":"Broken wheel PID-1001","body":"Scroll wheel stopped working."}'

cloudflared tunnel --url http://127.0.0.1:8000
```

*(Copy the `https://....trycloudflare.com` URL + `/predict` into Apps Script Property `ML_API_URL` if the tunnel URL changed.)*
