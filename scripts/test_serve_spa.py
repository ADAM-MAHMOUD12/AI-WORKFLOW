import json
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


SCRIPT = Path(__file__).with_name("serve-spa.py")


def available_port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


class SinglePageServerTests(unittest.TestCase):
    def test_runtime_config_is_per_frontend_process_and_not_cached(self):
        frontend_port = available_port()
        class HealthHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"status":"ok","service":"AI TaskFlow Backend"}')

            def log_message(self, _format, *_args):
                return

        api_server = ThreadingHTTPServer(("127.0.0.1", 0), HealthHandler)
        api_port = api_server.server_address[1]
        api_thread = threading.Thread(target=api_server.serve_forever, daemon=True)
        api_thread.start()
        with tempfile.TemporaryDirectory() as temporary_directory:
            Path(temporary_directory, "index.html").write_text(
                '<script src="/taskflow-runtime.js"></script>',
                encoding="utf-8",
            )
            server = subprocess.Popen(
                [
                    sys.executable,
                    str(SCRIPT),
                    temporary_directory,
                    "127.0.0.1",
                    str(frontend_port),
                    "--api-port",
                    str(api_port),
                    "--engine3d-port",
                    "3123",
                    "--engine2d-port",
                    "5175",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            try:
                url = f"http://127.0.0.1:{frontend_port}/taskflow-runtime.js?cache=ignored"
                deadline = time.monotonic() + 5
                while True:
                    try:
                        with urllib.request.urlopen(url, timeout=1) as response:
                            script = response.read().decode("utf-8")
                            cache_control = response.headers.get("Cache-Control", "")
                        break
                    except OSError:
                        if server.poll() is not None or time.monotonic() >= deadline:
                            self.fail("The per-instance static server did not become ready.")
                        time.sleep(0.05)

                payload = script.removeprefix("window.TASKFLOW_PORTS=Object.freeze(").removesuffix(");\n")
                self.assertEqual(json.loads(payload), {
                    "api": api_port,
                    "frontend": frontend_port,
                    "engine3d": 3123,
                    "engine2d": 5175,
                })
                self.assertIn("no-store", cache_control.lower())
                subprocess.run(
                    [
                        sys.executable,
                        str(Path(__file__).with_name("check-taskflow-runtime.py")),
                        f"http://127.0.0.1:{frontend_port}/",
                        str(api_port),
                        str(frontend_port),
                    ],
                    check=True,
                )
            finally:
                server.terminate()
                server.wait(timeout=5)
                api_server.shutdown()
                api_server.server_close()
                api_thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()
