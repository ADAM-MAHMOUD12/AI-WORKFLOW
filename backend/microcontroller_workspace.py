from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Literal

from fastapi import HTTPException

from programming_workspace import (
    MAX_CAPTURE_BYTES,
    MAX_OUTPUT_LENGTH,
    _project_directory,
    _write_project_files,
)

ARDUINO_CLI_URL = "https://arduino.github.io/arduino-cli/latest/installation/"
CLI_TIMEOUT_SECONDS = 120
PACKAGE_TIMEOUT_SECONDS = 900
PORT_PATTERN = re.compile(r"^(?:COM[1-9][0-9]*|/dev/(?:tty|cu)\.[A-Za-z0-9._-]+|/dev/(?:ttyUSB|ttyACM)[0-9]+)$", re.IGNORECASE)
FQBN_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.=,-]+)*$")
PACKAGE_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)?(?:@[A-Za-z0-9_.+-]+)?$")
LIBRARY_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ +#()-]{0,98}(?:@[A-Za-z0-9_.+-]+)?$")
ALLOWED_INDEX_URLS = {
    "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
    "https://arduino.esp8266.com/stable/package_esp8266com_index.json",
    "https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json",
}


def _arduino_cli() -> str:
    executable = shutil.which("arduino-cli")
    if not executable:
        raise HTTPException(
            status_code=503,
            detail=f"Arduino CLI is not installed or is not available on PATH. Install it from {ARDUINO_CLI_URL}.",
        )
    return executable


def _run_cli(
    arguments: list[str],
    *,
    cwd: Path | None = None,
    timeout: int = CLI_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    try:
        result = subprocess.run(
            [_arduino_cli(), "--no-color", "--log-level", "error", *arguments],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
        )
    except subprocess.TimeoutExpired as exc:
        captured = []
        for part in (exc.stdout, exc.stderr):
            if isinstance(part, bytes):
                part = part.decode("utf-8", errors="replace")
            if part:
                captured.append(part)
        output = "\n".join(captured)
        return {
            "exit_code": -1,
            "output": (output + "\nArduino CLI command timed out.").strip()[-MAX_OUTPUT_LENGTH:],
            "timed_out": True,
        }
    except OSError as exc:
        raise HTTPException(status_code=503, detail=f"Could not start Arduino CLI: {exc}") from exc

    output = "\n".join(part for part in (result.stdout, result.stderr) if part).strip()
    if len(output.encode("utf-8")) > MAX_CAPTURE_BYTES:
        output = output[-MAX_OUTPUT_LENGTH:] + "\nOutput truncated."
    return {
        "exit_code": result.returncode,
        "output": output[-MAX_OUTPUT_LENGTH:],
        "timed_out": False,
    }


def _require_value(value: str | None, label: str, pattern: re.Pattern[str]) -> str:
    if value is None or not pattern.fullmatch(value):
        raise HTTPException(status_code=422, detail=f"Choose a valid {label}.")
    return value


def run_microcontroller_action(
    owner_id: str | None,
    action: Literal[
        "status",
        "boards",
        "cores",
        "libraries",
        "search-cores",
        "search-libraries",
        "update-index",
        "install-core",
        "install-library",
        "compile",
        "upload",
    ],
    *,
    project_id: str | None = None,
    files: list[dict[str, str]] | None = None,
    query: str | None = None,
    identifier: str | None = None,
    fqbn: str | None = None,
    port: str | None = None,
    additional_urls: list[str] | None = None,
) -> dict[str, Any]:
    urls = additional_urls or []
    if len(urls) > 3 or any(url not in ALLOWED_INDEX_URLS for url in urls):
        raise HTTPException(status_code=422, detail="Choose a supported board index URL.")
    index_arguments = ["--additional-urls", ",".join(urls)] if urls else []

    if action == "status":
        executable = shutil.which("arduino-cli")
        if not executable:
            return {"available": False, "install_url": ARDUINO_CLI_URL}
        result = _run_cli(["version"])
        return {"available": result["exit_code"] == 0, **result}

    if action == "boards":
        return _run_cli(["--json", "board", "list"])
    if action == "cores":
        return _run_cli(["core", "list"])
    if action == "libraries":
        return _run_cli(["lib", "list"])
    if action == "search-cores":
        if not query or not query.strip() or len(query) > 100:
            raise HTTPException(status_code=422, detail="Enter a board platform search term.")
        updated = _run_cli([*index_arguments, "core", "update-index"], timeout=PACKAGE_TIMEOUT_SECONDS)
        if updated["exit_code"] != 0:
            return updated
        result = _run_cli([*index_arguments, "core", "search", query.strip()], timeout=PACKAGE_TIMEOUT_SECONDS)
        result["output"] = "\n".join(filter(None, (updated["output"], result["output"])))[-MAX_OUTPUT_LENGTH:]
        return result
    if action == "search-libraries":
        if not query or not query.strip() or len(query) > 100:
            raise HTTPException(status_code=422, detail="Enter a library search term.")
        updated = _run_cli(["lib", "update-index"], timeout=PACKAGE_TIMEOUT_SECONDS)
        if updated["exit_code"] != 0:
            return updated
        result = _run_cli(["lib", "search", query.strip()])
        result["output"] = "\n".join(filter(None, (updated["output"], result["output"])))[-MAX_OUTPUT_LENGTH:]
        return result
    if action == "update-index":
        return _run_cli([*index_arguments, "core", "update-index"], timeout=PACKAGE_TIMEOUT_SECONDS)
    if action == "install-core":
        core = _require_value(identifier, "board platform identifier", PACKAGE_PATTERN)
        updated = _run_cli([*index_arguments, "core", "update-index"], timeout=PACKAGE_TIMEOUT_SECONDS)
        if updated["exit_code"] != 0:
            return updated
        installed = _run_cli(
            [*index_arguments, "core", "install", core],
            timeout=PACKAGE_TIMEOUT_SECONDS,
        )
        installed["output"] = "\n".join(filter(None, (updated["output"], installed["output"])))[-MAX_OUTPUT_LENGTH:]
        return installed
    if action == "install-library":
        library = _require_value(identifier, "library name", LIBRARY_PATTERN)
        updated = _run_cli(["lib", "update-index"], timeout=PACKAGE_TIMEOUT_SECONDS)
        if updated["exit_code"] != 0:
            return updated
        installed = _run_cli(["lib", "install", library], timeout=PACKAGE_TIMEOUT_SECONDS)
        installed["output"] = "\n".join(filter(None, (updated["output"], installed["output"])))[-MAX_OUTPUT_LENGTH:]
        return installed

    if not project_id or not re.fullmatch(r"[a-f0-9]{32}", project_id):
        raise HTTPException(status_code=422, detail="Open a valid microcontroller project first.")
    target = _require_value(fqbn, "board FQBN", FQBN_PATTERN)
    selected_port = _require_value(port, "serial port", PORT_PATTERN) if action == "upload" else ""
    project_directory = _project_directory(owner_id, project_id)
    if project_directory.exists() and not project_directory.is_dir():
        raise HTTPException(status_code=400, detail="The microcontroller project path is not a directory.")
    project_directory.mkdir(parents=True, exist_ok=True)
    if files:
        _write_project_files(project_directory, files)

    sketch_directory = project_directory / "firmware"
    sketch_file = sketch_directory / "firmware.ino"
    if not sketch_file.is_file():
        raise HTTPException(status_code=422, detail="The project must contain firmware/firmware.ino.")

    if action == "compile":
        build_directory = project_directory / "build"
        if not build_directory.resolve().is_relative_to(project_directory.resolve()):
            raise HTTPException(status_code=400, detail="The firmware build directory cannot point outside the project.")
        return _run_cli(
            ["compile", "--fqbn", target, "--output-dir", str(build_directory), str(sketch_directory)],
            cwd=project_directory,
            timeout=PACKAGE_TIMEOUT_SECONDS,
        )

    if action == "upload":
        return _run_cli(
            ["upload", "--fqbn", target, "--port", selected_port, str(sketch_directory)],
            cwd=project_directory,
            timeout=PACKAGE_TIMEOUT_SECONDS,
        )
