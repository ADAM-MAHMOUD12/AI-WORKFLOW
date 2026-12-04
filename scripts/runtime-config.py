import argparse
import contextlib
import errno
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path


PORT_RANGES = {
    "api": (8000, 8099),
    "engine2d": (5174, 5273),
    "engine3d": (3002, 3101),
    "frontend": (5173, 5272),
}


def is_available(port: int) -> bool:
    addresses = {"127.0.0.1", "0.0.0.0", local_ip()}
    for address in addresses:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as server:
            server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 0)
            try:
                server.bind((address, port))
            except OSError:
                return False
    return True


def choose_ports() -> dict[str, int]:
    selected: dict[str, int] = {}
    for service, (first, last) in PORT_RANGES.items():
        port = next((candidate for candidate in range(first, last + 1)
                     if candidate not in selected.values() and is_available(candidate)), None)
        if port is None:
            raise RuntimeError(f"No available {service} port in the configured range.")
        selected[service] = port
    return selected


def write_runtime_config(ports: dict[str, int]) -> None:
    output = Path(__file__).resolve().parents[1] / "dist" / "taskflow-runtime.js"
    output.parent.mkdir(parents=True, exist_ok=True)
    values = {
        "api": ports["api"],
        "frontend": ports["frontend"],
        "engine3d": ports["engine3d"],
        "engine2d": ports["engine2d"],
    }
    output.write_text(
        f"window.TASKFLOW_PORTS=Object.freeze({json.dumps(values, separators=(',', ':'))});\n",
        encoding="utf-8",
    )


@contextlib.contextmanager
def startup_port_lock():
    lock_path = Path(tempfile.gettempdir()) / "AI-TaskFlow-startup.lock"
    with lock_path.open("a+b") as lock_file:
        lock_file.seek(0, os.SEEK_END)
        if lock_file.tell() == 0:
            lock_file.write(b"\0")
            lock_file.flush()

        while True:
            try:
                lock_file.seek(0)
                if os.name == "nt":
                    import msvcrt

                    msvcrt.locking(lock_file.fileno(), msvcrt.LK_LOCK, 1)
                else:
                    import fcntl

                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
                break
            except OSError as exc:
                if exc.errno not in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                    raise
                time.sleep(0.1)

        try:
            yield
        finally:
            lock_file.seek(0)
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(lock_file.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def start_backend(host: str) -> dict[str, int]:
    with startup_port_lock():
        ports = choose_ports()
        backend_dir = Path(__file__).resolve().parents[1] / "backend"
        environment = os.environ.copy()
        environment.update({
            "TASKFLOW_API_PORT": str(ports["api"]),
            "TASKFLOW_HOST": host,
            "OPENFILM_HOST": host,
            "OPENFILM_ADVERTISED_HOST": local_ip(),
            "OPENFILM_NO_UPDATE_CHECK": "1",
        })
        startup_info = None
        creation_flags = 0
        if os.name == "nt":
            startup_info = subprocess.STARTUPINFO()
            startup_info.lpTitle = "AI TaskFlow - Backend"
            creation_flags = subprocess.CREATE_NEW_CONSOLE
        process = subprocess.Popen(
            [sys.executable, "-X", "utf8", "-m", "uvicorn", "main:app",
             "--host", host, "--port", str(ports["api"])],
            cwd=backend_dir,
            env=environment,
            creationflags=creation_flags,
            startupinfo=startup_info,
        )
        health_url = f"http://127.0.0.1:{ports['api']}/health"
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f"The backend exited during startup (exit code {process.returncode}).")
            try:
                with urllib.request.urlopen(health_url, timeout=1) as response:
                    health = json.load(response)
                if (
                    response.status == 200
                    and isinstance(health, dict)
                    and health.get("service") == "AI TaskFlow Backend"
                ):
                    return ports
            except (OSError, TimeoutError, urllib.error.URLError, json.JSONDecodeError):
                time.sleep(0.25)
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=5)
        raise RuntimeError("The backend did not become ready within 30 seconds.")


def local_ip() -> str:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as route:
        try:
            route.connect(("192.0.2.1", 1))
            address = route.getsockname()[0]
            if address and not address.startswith("127.") and not address.startswith("169.254."):
                return address
        except OSError:
            pass
    return "127.0.0.1"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=("discover", "write", "start-backend"))
    parser.add_argument("ports", nargs="*")
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()

    if args.command == "discover":
        ports = choose_ports()
    elif args.command == "start-backend":
        ports = start_backend(args.host)
    else:
        if len(args.ports) != 4:
            raise SystemExit("write requires API, frontend, 3D, and 2D ports.")
        api, frontend, engine3d, engine2d = (int(port) for port in args.ports)
        if any(not 1 <= port <= 65535 for port in (api, frontend, engine3d, engine2d)):
            raise SystemExit("Port values must be between 1 and 65535.")
        ports = {
            "api": api,
            "frontend": frontend,
            "engine3d": engine3d,
            "engine2d": engine2d,
        }
        write_runtime_config(ports)

    print("|".join((
        str(ports["api"]),
        str(ports["frontend"]),
        str(ports["engine3d"]),
        str(ports["engine2d"]),
        local_ip(),
    )))


if __name__ == "__main__":
    main()
