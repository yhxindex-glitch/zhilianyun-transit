"""Open this local workspace in the default browser, reusing a running instance."""

from pathlib import Path
import json
import os
import threading
import time
from urllib.request import build_opener, ProxyHandler
import webbrowser

PORT = 8765
URL = f"http://127.0.0.1:{PORT}/"
opener = build_opener(ProxyHandler({}))


def ready():
    try:
        with opener.open(URL + "health", timeout=1) as f:
            return json.load(f).get("service") == "transit"
    except (OSError, ValueError):
        return False


def open_when_ready():
    for _ in range(60):
        if ready():
            webbrowser.open(URL)
            return
        time.sleep(0.4)


if __name__ == "__main__":
    os.chdir(Path(__file__).resolve().parent)
    if ready():
        webbrowser.open(URL)
    else:
        import uvicorn
        from server import app

        threading.Thread(target=open_when_ready, daemon=True).start()
        uvicorn.run(app, host="127.0.0.1", port=PORT, proxy_headers=False)
