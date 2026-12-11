"""python -m studio [options]"""

from __future__ import annotations

import argparse
import os
import sys
import threading
import webbrowser
from pathlib import Path

from . import APP_NAME, __version__
from .api import create_app
from .config import Settings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="studio",
        description="StudioLLM - a web control room for vLLM.",
    )
    parser.add_argument("--host", default=os.environ.get("STUDIO_HOST", "127.0.0.1"),
                        help="listen address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("STUDIO_PORT", "8080")),
                        help="UI and API port (default: 8080)")
    parser.add_argument("--data-dir", default=os.environ.get("STUDIO_DATA_DIR"),
                        help="where settings, logs and cloudflared live")
    parser.add_argument("--models-dir", default=os.environ.get("STUDIO_MODELS_DIR"),
                        help="where model weights are downloaded")
    parser.add_argument("--demo", action="store_true", help="serve a simulated model, no GPU needed")
    parser.add_argument("--tunnel", action="store_true", help="start a Cloudflare quick tunnel at launch")
    parser.add_argument("--open", dest="open_browser", action="store_true", help="open the browser")
    parser.add_argument("--no-open", dest="open_browser", action="store_false", help="do not open the browser")
    parser.set_defaults(open_browser=None)
    args = parser.parse_args(argv)

    settings = Settings(args.data_dir)
    if args.models_dir:
        settings.patch({"models_dir": str(Path(args.models_dir).expanduser())})
    if args.tunnel:
        settings.patch({"tunnel": {"auto_start": True}})

    app = create_app(settings, demo=args.demo, tunnel_auto=args.tunnel, server_port=args.port)

    local_url = f"http://127.0.0.1:{args.port}"
    key = settings.access_key
    print("")
    print(f"  {APP_NAME} {__version__}")
    print(f"  UI     {local_url}")
    print(f"  API    {local_url}/v1")
    print(f"  Key    {key}")
    print(f"  Data   {settings.data_dir}")
    print(f"  Models {settings.models_dir}")
    if args.demo:
        print("  Engine demo mode - replies are simulated")
    if args.tunnel:
        print("  Cloudflare tunnel is starting; open the UI to copy the public URL")
    print("")

    wants_browser = args.open_browser
    if wants_browser is None:
        wants_browser = os.name == "nt" or sys.platform == "darwin"
    if wants_browser and not Path("/kaggle").exists():
        threading.Timer(1.2, lambda: webbrowser.open(local_url)).start()

    import uvicorn
    uvicorn.run(app, host=args.host, port=args.port, log_level="info", access_log=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
