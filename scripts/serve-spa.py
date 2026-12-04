import argparse
import io
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


class SinglePageHandler(SimpleHTTPRequestHandler):
    def send_head(self):
        if self.path.split("?", 1)[0] == "/taskflow-runtime.js" and self.server.runtime_config:
            content = json.dumps(self.server.runtime_config, separators=(",", ":")).encode("utf-8")
            body = f"window.TASKFLOW_PORTS=Object.freeze({content.decode('utf-8')});\n".encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return io.BytesIO(body)
        requested_path = Path(self.translate_path(self.path))
        if not requested_path.is_file() and not Path(urlsplit(self.path).path).suffix:
            self.path = "/index.html"
        return super().send_head()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("host")
    parser.add_argument("port", type=int)
    parser.add_argument("--api-port", type=int)
    parser.add_argument("--engine3d-port", type=int)
    parser.add_argument("--engine2d-port", type=int)
    args = parser.parse_args()
    directory = args.directory.resolve()
    if not (directory / "index.html").is_file():
        raise FileNotFoundError(f"Static application entry point is missing: {directory / 'index.html'}")

    runtime_config = None
    if args.api_port is not None:
        runtime_config = {
            "api": args.api_port,
            "frontend": args.port,
            "engine3d": args.engine3d_port,
            "engine2d": args.engine2d_port,
        }
    handler = partial(SinglePageHandler, directory=str(directory))
    server = ThreadingHTTPServer((args.host, args.port), handler)
    server.runtime_config = runtime_config
    server.serve_forever()


if __name__ == "__main__":
    main()
