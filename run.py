import uvicorn
import os

if __name__ == "__main__":
    host = os.environ.get("APP_HOST", "127.0.0.1")
    port = int(os.environ.get("APP_PORT", "8000"))
    print(f"\n  SmartRoad Twin démarré sur http://{host}:{port}\n")
    uvicorn.run("app.main:app", host=host, port=port, reload=False)
