from __future__ import annotations

import atexit
import ctypes
import os
import re
import shutil
import subprocess
import shlex
import hashlib
import http.client
import io
import json
import platform
import queue
import stat
import sys
import tempfile
import threading
import time
import tarfile
import urllib.error
import urllib.request
import uuid
import zipfile
from pathlib import Path
from pathlib import PurePosixPath
from typing import Any, Literal
from urllib.parse import urlparse

from fastapi import HTTPException
from download_progress import (
    DownloadCancelled,
    advance_download,
    begin_download,
    download_cancelled,
    finish_download,
    register_download_process,
    set_download_progress,
    unregister_download_process,
)

from programming_workspace import (
    MAX_CAPTURE_BYTES,
    MAX_OUTPUT_LENGTH,
    _owner_directory,
    _project_directory,
    _write_project_files,
)

ARDUINO_CLI_URL = "https://arduino.github.io/arduino-cli/latest/installation/"
ARDUINO_CLI_RELEASE_API = "https://api.github.com/repos/arduino/arduino-cli/releases/latest"
ARDUINO_CLI_ROOT = Path(__file__).resolve().parent / "data" / "tools" / "arduino-cli"
MICROCONTROLLER_WORKSPACE_ROOT = Path(__file__).resolve().parent / "data" / "microcontroller-workspaces"
INSTALL_LOCATION_CONFIG = Path(__file__).resolve().parent / "data" / "arduino-install-location.json"
INSTALL_LOCATION_LOCK = threading.Lock()
ARDUINO_ALIAS_LOCK = threading.Lock()
ARDUINO_DIRECTORY_ALIASES: dict[str, tuple[str, bool]] = {}
ARDUINO_ALIAS_CLEANUP_REGISTERED = False
_MICROCONTROLLER_RUN_LOGS: dict[str, dict[str, Any]] = {}
_MICROCONTROLLER_RUN_LOGS_LOCK = threading.Lock()


def begin_microcontroller_live_run(run_id: str) -> None:
    with _MICROCONTROLLER_RUN_LOGS_LOCK:
        _MICROCONTROLLER_RUN_LOGS[run_id] = {
            "lines": [],
            "running": True,
            "exit_code": None,
            "result": None,
        }


def append_microcontroller_live_output(run_id: str, text: str) -> None:
    if not run_id or not text:
        return
    with _MICROCONTROLLER_RUN_LOGS_LOCK:
        entry = _MICROCONTROLLER_RUN_LOGS.get(run_id)
        if entry is None:
            return
        lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        for line in lines:
            if line:
                entry["lines"].append(line[-4000:])
                if len(entry["lines"] ) > 4000:
                    del entry["lines"][:-4000]


def finish_microcontroller_live_run(run_id: str, result: dict[str, Any] | None, exit_code: int | None = None) -> None:
    with _MICROCONTROLLER_RUN_LOGS_LOCK:
        entry = _MICROCONTROLLER_RUN_LOGS.get(run_id)
        if entry is not None:
            entry["running"] = False
            entry["exit_code"] = exit_code if exit_code is not None else (result or {}).get("exit_code")
            entry["result"] = result


def get_microcontroller_live_run(run_id: str) -> dict[str, Any]:
    with _MICROCONTROLLER_RUN_LOGS_LOCK:
        entry = _MICROCONTROLLER_RUN_LOGS.get(run_id)
        if entry is None:
            return {"found": False, "running": False, "lines": [], "exit_code": None, "result": None}
        return {"found": True, **entry, "lines": list(entry["lines"])}
ARDUINO_CLI_MAX_ARCHIVE_BYTES = 40 * 1024 * 1024
ARDUINO_CLI_MAX_EXECUTABLE_BYTES = 120 * 1024 * 1024
CLI_TIMEOUT_SECONDS = 120
PACKAGE_TIMEOUT_SECONDS = 900
LIBRARY_SEARCH_OUTPUT_LIMIT = 5 * 1024 * 1024
CORE_LIST_OUTPUT_LIMIT = 5 * 1024 * 1024
ARDUINO_CLI_INSTALL_LOCK = threading.Lock()
PORT_PATTERN = re.compile(r"^(?:COM[1-9][0-9]*|/dev/(?:tty|cu)\.[A-Za-z0-9._-]+|/dev/(?:ttyUSB|ttyACM)[0-9]+)$", re.IGNORECASE)
FQBN_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.=,-]+)*$")
PACKAGE_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)?(?:@[A-Za-z0-9_.+-]+)?$")
LIBRARY_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ +#()-]{0,98}(?:@[A-Za-z0-9_.+-]+)?$")
RELEASE_VERSION_PATTERN = re.compile(r"^v?([0-9]+\.[0-9]+\.[0-9]+)$")
SHA256_PATTERN = re.compile(r"^[a-f0-9]{64}$")
ANSI_ESCAPE_PATTERN = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
CLI_DOWNLOAD_PROGRESS_PATTERN = re.compile(
    r"(?P<downloaded>[0-9]+(?:\.[0-9]+)?)\s*(?P<download_unit>B|kB|MB|GB|KiB|MiB|GiB)"
    r"\s*/\s*(?P<total>[0-9]+(?:\.[0-9]+)?)\s*(?P<total_unit>B|kB|MB|GB|KiB|MiB|GiB)",
    re.IGNORECASE,
)
DOWNLOAD_UNIT_BYTES = {
    "b": 1,
    "kb": 1_000,
    "mb": 1_000_000,
    "gb": 1_000_000_000,
    "kib": 1_024,
    "mib": 1_048_576,
    "gib": 1_073_741_824,
}
ALLOWED_INDEX_URLS = {
    "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
    "https://arduino.esp8266.com/stable/package_esp8266com_index.json",
    "https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json",
}


def _managed_arduino_cli() -> Path:
    executable_name = "arduino-cli.exe" if os.name == "nt" else "arduino-cli"
    return ARDUINO_CLI_ROOT / executable_name


def _selected_install_location() -> Path | None:
    config_path = INSTALL_LOCATION_CONFIG
    if config_path.is_symlink():
        raise HTTPException(status_code=500, detail="The Arduino installation-location settings file is invalid.")
    if not config_path.exists():
        return None
    try:
        settings = json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=500, detail="Could not read the Arduino installation-location settings.") from exc
    if not isinstance(settings, dict) or not isinstance(settings.get("path"), str):
        raise HTTPException(status_code=500, detail="The Arduino installation-location settings are invalid.")
    selected = Path(settings["path"])
    if not selected.is_absolute() or selected.is_symlink() or not selected.is_dir():
        raise HTTPException(status_code=409, detail="The selected Arduino installation folder is unavailable. Choose it again.")
    return selected.resolve()


def _save_install_location(location_path: str | None) -> dict[str, Any]:
    if not location_path or not location_path.strip():
        raise HTTPException(status_code=422, detail="Enter an existing Arduino installation folder path.")
    folder = Path(location_path.strip()).expanduser()
    if not folder.is_absolute() or folder.is_symlink() or not folder.is_dir():
        raise HTTPException(status_code=422, detail="Choose an existing folder using its full absolute path.")
    resolved_folder = folder.resolve()
    config_path = INSTALL_LOCATION_CONFIG
    if config_path.is_symlink():
        raise HTTPException(status_code=500, detail="The Arduino installation-location settings file is invalid.")
    config_path.parent.mkdir(parents=True, exist_ok=True)
    with INSTALL_LOCATION_LOCK:
        temporary_path = config_path.with_suffix(".tmp")
        temporary_path.write_text(json.dumps({"path": str(resolved_folder)}), encoding="utf-8")
        os.replace(temporary_path, config_path)
    return {"cancelled": False, "location": str(resolved_folder), "location_selected": True}


def _cli_environment() -> dict[str, str]:
    environment = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
    location = _selected_install_location()
    if location is not None:
        cli_location = _arduino_cli_location(location)
        environment.update({
            "ARDUINO_DIRECTORIES_DATA": str(cli_location / "data"),
            "ARDUINO_DIRECTORIES_DOWNLOADS": str(cli_location / "downloads"),
            "ARDUINO_DIRECTORIES_USER": str(cli_location / "user"),
        })
    return environment


def _arduino_cli_location(location: Path) -> Path:
    if os.name != "nt" or not any(character.isspace() for character in str(location)):
        return location
    global ARDUINO_ALIAS_CLEANUP_REGISTERED
    normalized_location = str(location.resolve())
    alias_key = normalized_location.casefold()
    with ARDUINO_ALIAS_LOCK:
        existing_alias = ARDUINO_DIRECTORY_ALIASES.get(alias_key)
        if existing_alias:
            return Path(f"{existing_alias[0]}\\")

        for letter in "ZYXWVUTSRQPONMLKJIHGFED":
            target_buffer = ctypes.create_unicode_buffer(32768)
            if ctypes.windll.kernel32.QueryDosDeviceW(f"{letter}:", target_buffer, len(target_buffer)):
                device_target = target_buffer.value.removeprefix("\\??\\").rstrip("\\")
                if device_target.casefold() == normalized_location.casefold():
                    ARDUINO_DIRECTORY_ALIASES[alias_key] = (f"{letter}:", False)
                    return Path(f"{letter}:\\")

        available_drives = ctypes.windll.kernel32.GetLogicalDrives()
        last_error = ""
        for letter in "ZYXWVUTSRQPONMLKJIHGFED":
            bit = 1 << (ord(letter) - ord("A"))
            if available_drives & bit:
                continue
            drive = f"{letter}:"
            try:
                result = subprocess.run(
                    ["subst", drive, normalized_location],
                    capture_output=True,
                    text=True,
                    timeout=10,
                    check=False,
                )
            except (OSError, subprocess.SubprocessError) as exc:
                last_error = str(exc)
                continue
            if result.returncode != 0:
                last_error = (result.stderr or result.stdout).strip()
                continue
            ARDUINO_DIRECTORY_ALIASES[alias_key] = (drive, True)
            if not ARDUINO_ALIAS_CLEANUP_REGISTERED:
                atexit.register(_cleanup_arduino_directory_aliases)
                ARDUINO_ALIAS_CLEANUP_REGISTERED = True
            return Path(f"{drive}\\")

        raise HTTPException(
            status_code=500,
            detail=(
                "Could not create a temporary Windows drive alias for the Arduino installation folder. "
                f"Choose a folder path without spaces and try again. {last_error}"
            ),
        )


def _cleanup_arduino_directory_aliases() -> None:
    with ARDUINO_ALIAS_LOCK:
        aliases = [
            drive
            for drive, created_by_taskflow in ARDUINO_DIRECTORY_ALIASES.values()
            if created_by_taskflow
        ]
        ARDUINO_DIRECTORY_ALIASES.clear()
    for drive in aliases:
        try:
            result = subprocess.run(
                ["subst", drive, "/D"],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            print(f"Could not remove temporary Arduino drive {drive}: {exc}", file=sys.stderr)
            continue
        if result.returncode != 0:
            print(
                f"Could not remove temporary Arduino drive {drive}: {(result.stderr or result.stdout).strip()}",
                file=sys.stderr,
            )


def _require_selected_install_location() -> Path:
    location = _selected_install_location()
    if location is None:
        raise HTTPException(
            status_code=409,
            detail="Choose an Arduino installation folder before installing a board platform or library.",
        )
    return location


def delete_microcontroller_workspaces(owner_id: str) -> None:
    root = MICROCONTROLLER_WORKSPACE_ROOT
    if root.is_symlink():
        raise HTTPException(status_code=400, detail="The microcontroller workspace root is invalid.")
    owner_directory = _owner_directory(owner_id, root)
    if owner_directory.is_symlink():
        raise HTTPException(status_code=400, detail="The microcontroller workspace path is invalid.")
    if not owner_directory.exists():
        return
    resolved_root = root.resolve()
    resolved_owner = owner_directory.resolve()
    if not resolved_owner.is_relative_to(resolved_root):
        raise HTTPException(status_code=400, detail="The microcontroller workspace path is outside its root.")
    if not resolved_owner.is_dir():
        raise HTTPException(status_code=400, detail="The microcontroller workspace path is not a directory.")
    shutil.rmtree(resolved_owner)


def _validate_managed_cli_path() -> Path:
    executable = _managed_arduino_cli()
    if ARDUINO_CLI_ROOT.is_symlink() or executable.is_symlink():
        raise HTTPException(status_code=400, detail="The managed Arduino CLI path cannot use symbolic links.")
    if executable.exists() and not executable.resolve().is_relative_to(ARDUINO_CLI_ROOT.resolve()):
        raise HTTPException(status_code=400, detail="The managed Arduino CLI executable must remain inside its installation directory.")
    return executable


def _arduino_cli() -> str:
    executable = shutil.which("arduino-cli")
    if executable:
        return executable
    managed = _validate_managed_cli_path()
    if managed.is_file():
        return str(managed)
    raise HTTPException(status_code=503, detail=f"Arduino CLI is not installed. Install it from {ARDUINO_CLI_URL}.")


def _read_url(
    url: str,
    *,
    max_bytes: int,
    timeout: int = 30,
    download_label: str | None = None,
) -> bytes:
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "AI-TaskFlow-Microcontrollers",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            final_url = urlparse(response.geturl())
            if final_url.scheme != "https" or final_url.hostname not in {
                "api.github.com",
                "github.com",
                "release-assets.githubusercontent.com",
                "objects.githubusercontent.com",
            }:
                raise HTTPException(status_code=502, detail="Arduino CLI download did not use a secure HTTPS URL.")
            if response.headers.get("Content-Length"):
                try:
                    content_length = int(response.headers["Content-Length"])
                    if content_length > max_bytes:
                        raise HTTPException(status_code=502, detail="Arduino CLI download exceeds the size limit.")
                except ValueError as exc:
                    raise HTTPException(status_code=502, detail="Arduino CLI download has an invalid size.") from exc
            else:
                content_length = None
            download_id = f"arduino-cli-{uuid.uuid4().hex}" if download_label else None
            if download_id:
                begin_download(download_id, content_length, label=download_label)
            data = bytearray()
            try:
                while chunk := response.read(64 * 1024):
                    if download_id and download_cancelled(download_id):
                        raise DownloadCancelled("Download was stopped by the user.")
                    data.extend(chunk)
                    if len(data) > max_bytes:
                        raise HTTPException(status_code=502, detail="Arduino CLI download exceeds the size limit.")
                    if download_id:
                        advance_download(download_id, len(chunk))
            except (DownloadCancelled, HTTPException, http.client.HTTPException, OSError, urllib.error.URLError) as exc:
                if download_id:
                    finish_download(download_id, False, str(exc))
                raise
            if download_id:
                finish_download(download_id, True)
            return bytes(data)
    except urllib.error.URLError as exc:
        raise HTTPException(status_code=503, detail=f"Could not download Arduino CLI: {exc.reason}") from exc


def _release_asset_name() -> str:
    if os.name != "nt":
        raise HTTPException(
            status_code=503,
            detail=f"Automatic Arduino CLI download currently supports Windows. Install it from {ARDUINO_CLI_URL}.",
        )
    architecture = platform.machine().lower()
    asset_architecture = {
        "amd64": "64bit",
        "x86_64": "64bit",
        "arm64": "ARM64",
        "aarch64": "ARM64",
        "x86": "32bit",
        "i386": "32bit",
        "i686": "32bit",
    }.get(architecture)
    if not asset_architecture:
        raise HTTPException(status_code=501, detail=f"Automatic Arduino CLI download does not support {architecture}.")
    return asset_architecture


def _install_arduino_cli() -> tuple[Path, str]:
    with ARDUINO_CLI_INSTALL_LOCK:
        existing = _validate_managed_cli_path()
        if existing.is_file():
            return existing, "already-installed"

        release_data = _read_url(
            ARDUINO_CLI_RELEASE_API,
            max_bytes=2 * 1024 * 1024,
            download_label="تنزيل معلومات Arduino CLI",
        )
        try:
            release = json.loads(release_data)
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise HTTPException(status_code=502, detail="Arduino CLI release metadata is not valid JSON.") from exc
        if (
            not isinstance(release, dict)
            or release.get("draft") is True
            or release.get("prerelease") is True
            or not isinstance(release.get("tag_name"), str)
        ):
            raise HTTPException(status_code=502, detail="No stable Arduino CLI release is available.")
        version_match = RELEASE_VERSION_PATTERN.fullmatch(release["tag_name"])
        if not version_match:
            raise HTTPException(status_code=502, detail="Arduino CLI release has an invalid version tag.")
        version = version_match.group(1)
        asset_architecture = _release_asset_name()
        asset_name = f"arduino-cli_{version}_Windows_{asset_architecture}.zip"
        assets = release.get("assets")
        if not isinstance(assets, list):
            raise HTTPException(status_code=502, detail="Arduino CLI release assets are missing.")
        asset = next((item for item in assets if isinstance(item, dict) and item.get("name") == asset_name), None)
        if not asset:
            raise HTTPException(status_code=502, detail=f"Arduino CLI release does not provide {asset_name}.")
        digest = asset.get("digest")
        download_url = asset.get("browser_download_url")
        expected_digest = digest.removeprefix("sha256:") if isinstance(digest, str) else ""
        if (
            not isinstance(download_url, str)
            or not download_url.startswith("https://github.com/arduino/arduino-cli/releases/download/")
            or not SHA256_PATTERN.fullmatch(expected_digest)
        ):
            raise HTTPException(status_code=502, detail="Arduino CLI release asset has no trusted SHA-256 metadata.")

        archive_bytes = _read_url(
            download_url,
            max_bytes=ARDUINO_CLI_MAX_ARCHIVE_BYTES,
            timeout=180,
            download_label="تنزيل Arduino CLI",
        )
        if not hashlib.sha256(archive_bytes).hexdigest() == expected_digest:
            raise HTTPException(status_code=502, detail="Arduino CLI archive SHA-256 verification failed.")

        executable_name = "arduino-cli.exe"
        try:
            with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
                executable_members = [
                    member for member in archive.infolist()
                    if PurePosixPath(member.filename).name == executable_name
                    and not stat.S_ISLNK(member.external_attr >> 16)
                ]
                if len(executable_members) != 1:
                    raise HTTPException(status_code=502, detail="Arduino CLI archive has an invalid executable layout.")
                executable_member = executable_members[0]
                if executable_member.file_size < 1 or executable_member.file_size > ARDUINO_CLI_MAX_EXECUTABLE_BYTES:
                    raise HTTPException(status_code=502, detail="Arduino CLI executable has an invalid size.")
                executable_bytes = archive.read(executable_member)
        except (OSError, zipfile.BadZipFile, RuntimeError) as exc:
            raise HTTPException(status_code=502, detail="Arduino CLI archive is invalid.") from exc

        ARDUINO_CLI_ROOT.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="arduino-cli-", dir=ARDUINO_CLI_ROOT) as staging:
            staged_executable = Path(staging) / executable_name
            staged_executable.write_bytes(executable_bytes)
            managed = _managed_arduino_cli()
            os.replace(staged_executable, managed)
        return managed, version


def _run_cli(
    arguments: list[str],
    *,
    cwd: Path | None = None,
    timeout: int = CLI_TIMEOUT_SECONDS,
    output_limit: int = MAX_OUTPUT_LENGTH,
    track_download_label: str | None = None,
    track_install_root: Path | None = None,
    live_output_callback: Any | None = None,
) -> dict[str, Any]:
    download_id = f"arduino-cli-{uuid.uuid4().hex}" if track_download_label else None
    install_started_at = time.time()
    if download_id:
        begin_download(download_id, None, label=track_download_label)
        if track_install_root:
            set_download_progress(
                download_id,
                0,
                None,
                detail="فحص الحزم المحمّلة مسبقًا؛ سيُعاد استخدام المكتمل منها وتجاوز تنزيله.",
            )
    try:
        log_level = "info" if track_install_root else "error"
        process = subprocess.Popen(
            [_arduino_cli(), "--no-color", "--log-level", log_level, *arguments],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            env=_cli_environment(),
        )
        if download_id:
            register_download_process(download_id, process)
    except OSError as exc:
        if download_id:
            finish_download(download_id, False, f"Could not start Arduino CLI: {exc}")
        raise HTTPException(status_code=503, detail=f"Could not start Arduino CLI: {exc}") from exc

    chunks: queue.Queue[bytes | None] = queue.Queue()

    def read_output() -> None:
        assert process.stdout is not None
        while chunk := process.stdout.read1(8192):
            chunks.put(chunk)
        chunks.put(None)

    reader = threading.Thread(target=read_output, daemon=True)
    reader.start()
    extraction_stop = threading.Event()
    extraction_tracker = None
    if download_id and track_install_root:
        extraction_tracker = threading.Thread(
            target=_monitor_package_extraction,
            args=(download_id, track_install_root, install_started_at, extraction_stop),
            daemon=True,
        )
        extraction_tracker.start()
    deadline = time.monotonic() + timeout
    output = ""
    captured_bytes = 0
    output_truncated = False
    pending = ""
    reader_finished = False
    timed_out = False

    def consume_progress_line(line: str) -> None:
        if not download_id:
            return
        clean_line = ANSI_ESCAPE_PATTERN.sub("", line).strip()
        cached_detail = _cached_download_detail(clean_line)
        if cached_detail:
            set_download_progress(
                download_id,
                0,
                None,
                detail=cached_detail,
                stage="downloading",
            )
            return
        progress = _parse_cli_download_progress(line)
        if not progress:
            return
        downloaded, total, item = progress
        set_download_progress(download_id, downloaded, total, detail=item, stage="downloading")

    while not reader_finished:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            timed_out = True
            process.kill()
            process.wait()
            break
        try:
            chunk = chunks.get(timeout=min(0.1, remaining))
        except queue.Empty:
            if process.poll() is not None and not reader.is_alive():
                break
            continue
        if chunk is None:
            reader_finished = True
            continue
        text = chunk.decode("utf-8", errors="replace")
        if live_output_callback:
            try:
                live_output_callback(text)
            except Exception:
                pass
        captured_bytes += len(chunk)
        if captured_bytes > max(MAX_CAPTURE_BYTES, output_limit):
            output_truncated = True
        output = (output + text)[-(output_limit + 1):]
        lines = re.split(r"[\r\n]", pending + text)
        pending = lines.pop()
        for line in lines:
            consume_progress_line(line)
    if pending:
        consume_progress_line(pending)
    extraction_stop.set()
    if extraction_tracker:
        extraction_tracker.join(timeout=3)
    if download_id:
        unregister_download_process(download_id)
    if timed_out:
        result = {
            "exit_code": -1,
            "output": (output + "\nArduino CLI command timed out.").strip()[-output_limit:],
            "timed_out": True,
        }
        if download_id:
            finish_download(download_id, False, "انتهت مهلة Arduino CLI أثناء التنزيل.")
        return result
    return_code = process.wait()
    if output_truncated:
        output = output[-output_limit:] + "\nOutput truncated."
    result = {
        "exit_code": return_code,
        "output": output.strip()[-output_limit:],
        "timed_out": False,
    }
    if download_id:
        finish_download(
            download_id,
            return_code == 0,
            None if return_code == 0 else "فشل Arduino CLI أثناء التنزيل.",
        )
    return result


def _archive_unpacked_size(archive_path: Path) -> int:
    try:
        if archive_path.suffix.lower() == ".zip":
            with zipfile.ZipFile(archive_path) as archive:
                return sum(item.file_size for item in archive.infolist() if not item.is_dir())
        if archive_path.name.lower().endswith((".tar.gz", ".tgz", ".tar.bz2", ".tar.xz")):
            with tarfile.open(archive_path, "r:*") as archive:
                return sum(item.size for item in archive if item.isfile())
    except (OSError, EOFError, tarfile.TarError, zipfile.BadZipFile):
        return 0
    return 0


def _archive_top_level_names(archive_path: Path) -> set[str]:
    try:
        if archive_path.suffix.lower() == ".zip":
            with zipfile.ZipFile(archive_path) as archive:
                names = (item.filename for item in archive.infolist() if not item.is_dir())
                return {PurePosixPath(name).parts[0].lower() for name in names if PurePosixPath(name).parts}
        if archive_path.name.lower().endswith((".tar.gz", ".tgz", ".tar.bz2", ".tar.xz")):
            with tarfile.open(archive_path, "r:*") as archive:
                names = (item.name for item in archive if item.isfile())
                return {PurePosixPath(name).parts[0].lower() for name in names if PurePosixPath(name).parts}
    except (OSError, EOFError, tarfile.TarError, zipfile.BadZipFile):
        return set()
    return set()


def _estimate_recent_archive_extraction(install_root: Path, started_at: float) -> int:
    package_archives = install_root / "downloads" / "packages"
    if not package_archives.is_dir():
        return 0
    expected_bytes = 0
    for archive_path in package_archives.iterdir():
        try:
            if archive_path.is_file() and archive_path.stat().st_mtime >= started_at - 5:
                expected_bytes += _archive_unpacked_size(archive_path)
        except OSError:
            continue
    return expected_bytes


def _estimate_cached_package_extraction(install_root: Path, package_names: set[str]) -> int:
    package_archives = install_root / "downloads" / "packages"
    if not package_names or not package_archives.is_dir():
        return 0
    expected_bytes = 0
    for archive_path in package_archives.iterdir():
        try:
            if archive_path.is_file() and _archive_top_level_names(archive_path) & package_names:
                expected_bytes += _archive_unpacked_size(archive_path)
        except OSError:
            continue
    return expected_bytes


def _scan_package_extraction(install_root: Path, started_at: float) -> tuple[int, str, int, set[str]]:
    staging_root = install_root / "data" / "tmp"
    if not staging_root.is_dir():
        return 0, "", 0, set()

    extracted_bytes = 0
    newest_package = ""
    newest_activity = started_at
    extracted_files = 0
    package_names: set[str] = set()
    for package_directory in staging_root.glob("package-*"):
        if not package_directory.is_dir():
            continue
        try:
            directory_time = package_directory.stat().st_mtime
        except OSError:
            continue
        if directory_time < started_at - 5:
            continue
        for current_directory, child_directories, filenames in os.walk(package_directory):
            child_directories[:] = [
                child for child in child_directories
                if not (Path(current_directory) / child).is_symlink()
            ]
            for filename in filenames:
                file_path = Path(current_directory) / filename
                try:
                    file_stat = file_path.stat()
                except OSError:
                    continue
                if not stat.S_ISREG(file_stat.st_mode):
                    continue
                extracted_bytes += file_stat.st_size
                extracted_files += 1
                relative = file_path.relative_to(package_directory)
                if relative.parts:
                    package_names.add(relative.parts[0].lower())
                if file_stat.st_mtime >= newest_activity:
                    newest_activity = file_stat.st_mtime
                    newest_package = relative.parts[0] if relative.parts else filename
    return extracted_bytes, newest_package, extracted_files, package_names


def _monitor_package_extraction(
    download_id: str,
    install_root: Path,
    started_at: float,
    stop: threading.Event,
) -> None:
    expected_bytes = 0
    last_sample = 0.0
    while not stop.wait(2):
        try:
            extracted_bytes, current_package, extracted_files, package_names = _scan_package_extraction(
                install_root,
                started_at,
            )
            if extracted_bytes <= 0:
                continue
            now = time.monotonic()
            if now - last_sample >= 10:
                expected_bytes = _estimate_recent_archive_extraction(install_root, started_at)
                if expected_bytes <= extracted_bytes:
                    expected_bytes = _estimate_cached_package_extraction(
                        install_root,
                        package_names,
                    )
                last_sample = now
            detail = (
                f"فك {current_package} · {extracted_files:,} ملف"
                if current_package
                else f"فك ملفات الحزمة · {extracted_files:,} ملف"
            )
            set_download_progress(
                download_id,
                extracted_bytes,
                expected_bytes if expected_bytes > extracted_bytes else None,
                detail=detail,
                stage="extracting",
            )
        except (OSError, ValueError):
            continue


def _parse_cli_download_progress(line: str) -> tuple[int, int, str | None] | None:
    clean_line = ANSI_ESCAPE_PATTERN.sub("", line)
    match = CLI_DOWNLOAD_PROGRESS_PATTERN.search(clean_line)
    if not match:
        return None
    downloaded = int(float(match.group("downloaded")) * DOWNLOAD_UNIT_BYTES[match.group("download_unit").lower()])
    total = int(float(match.group("total")) * DOWNLOAD_UNIT_BYTES[match.group("total_unit").lower()])
    item = clean_line[:match.start()].strip(" :.-")
    if item.lower().startswith("downloading "):
        item = item[len("downloading "):].strip()
    return downloaded, total, item or None


def _cached_download_detail(line: str) -> str | None:
    clean_line = ANSI_ESCAPE_PATTERN.sub("", line).strip()
    lowered_line = clean_line.lower()
    if any(marker in lowered_line for marker in (
        "already downloaded",
        "already cached",
        "using cached",
        "skip download",
        "skipping download",
    )):
        return f"تخطي تنزيل الملف الموجود: {clean_line[-240:]}"
    return None


def _require_value(value: str | None, label: str, pattern: re.Pattern[str]) -> str:
    if value is None or not pattern.fullmatch(value):
        raise HTTPException(status_code=422, detail=f"Choose a valid {label}.")
    return value


def _library_search_results(output: str) -> list[dict[str, str]]:
    try:
        payload: Any = json.loads(output)
    except json.JSONDecodeError:
        return []
    entries = payload.get("libraries", []) if isinstance(payload, dict) else payload
    if not isinstance(entries, list):
        return []

    results: list[dict[str, str]] = []
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str):
            continue
        latest = entry.get("latest")
        if not isinstance(latest, dict):
            releases = entry.get("releases")
            latest = next(
                (release for release in releases if isinstance(release, dict) and release.get("status") == "latest"),
                releases[0] if isinstance(releases, list) and releases else {},
            ) if isinstance(releases, list) else {}
        author = entry.get("author") or latest.get("author", "")
        sentence = entry.get("sentence") or latest.get("sentence", "")
        results.append({
            "name": entry["name"],
            "version": latest.get("version", "") if isinstance(latest, dict) and isinstance(latest.get("version"), str) else "",
            "author": author if isinstance(author, str) else "",
            "sentence": sentence if isinstance(sentence, str) else "",
            "architectures": ", ".join(latest.get("architectures", []))
            if isinstance(latest, dict) and isinstance(latest.get("architectures"), list)
            and all(isinstance(item, str) for item in latest["architectures"])
            else "",
        })
    return results[:50]


def _core_is_installed(output: str, core: str) -> bool:
    try:
        payload: Any = json.loads(output)
    except json.JSONDecodeError:
        payload = None

    def contains_core(value: Any) -> bool:
        if isinstance(value, dict):
            platform_id = value.get("id", value.get("ID"))
            installed_version = value.get(
                "installed_version",
                value.get("installed", value.get("Installed")),
            )
            if platform_id == core and isinstance(installed_version, str) and installed_version.strip():
                return True
            return any(contains_core(item) for item in value.values())
        if isinstance(value, list):
            return any(contains_core(item) for item in value)
        return False

    if payload is not None:
        return contains_core(payload)
    return any(re.match(rf"^\s*{re.escape(core)}(?:\s|$)", line) for line in output.splitlines())


def _run_cli_with_retry(*args: Any, attempts: int = 2, **kwargs: Any) -> dict[str, Any]:
    last_result: dict[str, Any] | None = None
    for attempt in range(max(1, attempts)):
        last_result = _run_cli(*args, **kwargs)
        if last_result["exit_code"] == 0:
            return last_result
        if attempt + 1 < attempts:
            time.sleep(0.25)
    return last_result or {"exit_code": 1, "output": "Arduino CLI did not return a result.", "timed_out": False}


def run_microcontroller_action(
    owner_id: str | None,
    action: Literal[
        "status",
        "boards",
        "cores",
        "libraries",
        "search-cores",
        "search-libraries",
        "installation-location",
        "set-install-location",
        "check-platform",
        "update-index",
        "install-core",
        "install-library",
        "compile",
        "upload",
        "erase-flash",
    ],
    *,
    project_id: str | None = None,
    files: list[dict[str, str]] | None = None,
    query: str | None = None,
    identifier: str | None = None,
    fqbn: str | None = None,
    port: str | None = None,
    location_path: str | None = None,
    additional_urls: list[str] | None = None,
    shell: Literal["cmd", "powershell"] | None = None,
    command: str | None = None,
    live_output_callback: Any | None = None,
    auto_install: bool = True,
) -> dict[str, Any]:
    urls = additional_urls or []
    if len(urls) > 3 or any(url not in ALLOWED_INDEX_URLS for url in urls):
        raise HTTPException(status_code=422, detail="Choose a supported board index URL.")
    index_arguments = ["--additional-urls", ",".join(urls)] if urls else []

    if action == "status":
        executable = shutil.which("arduino-cli")
        auto_installed = False
        version = ""
        managed_cli = _validate_managed_cli_path()
        if not executable and not managed_cli.is_file():
            if not auto_install:
                return {"available": False, "auto_install_allowed": False, "install_url": ARDUINO_CLI_URL}
            managed, version = _install_arduino_cli()
            executable = str(managed)
            auto_installed = version != "already-installed"
        elif not executable:
            executable = str(managed_cli)
        result = _run_cli(["version"])
        return {
            "available": result["exit_code"] == 0,
            "auto_installed": auto_installed,
            "version": version,
            **result,
        }

    if action == "installation-location":
        location = _selected_install_location()
        return {
            "location": str(location) if location else "",
            "location_selected": location is not None,
            "exit_code": 0,
            "output": "",
        }
    if action == "set-install-location":
        return _save_install_location(location_path)
    if action == "check-platform":
        target = _require_value(fqbn, "board FQBN", FQBN_PATTERN)
        core = ":".join(target.split(":")[:2])
        result = _run_cli(
            [*index_arguments, "--json", "core", "list"],
            output_limit=CORE_LIST_OUTPUT_LIMIT,
        )
        if result["exit_code"] != 0:
            result["output"] = "تعذّر قراءة منصات Arduino المثبتة. تحقق من مجلد التثبيت واتصال الإنترنت ثم أعد المحاولة."
            result.update({
                "core": core,
                "core_installed": False,
                "location": str(_selected_install_location() or ""),
                "location_selected": _selected_install_location() is not None,
            })
            return result
        is_installed = _core_is_installed(result["output"], core)
        result.update({
            "core": core,
            "core_installed": is_installed,
            "location": str(_selected_install_location() or ""),
            "location_selected": _selected_install_location() is not None,
        })
        if not is_installed:
            result["output"] = f"Board platform {core} is not installed. Choose an installation folder and approve installation before building or uploading."
        else:
            result["output"] = f"منصة {core} مثبتة وجاهزة للبناء والرفع."
        return result

    if action == "boards":
        return _run_cli(["--json", "board", "list"])
    if action == "cores":
        return _run_cli(["core", "list"])
    if action == "libraries":
        return _run_cli(["lib", "list"])
    if action == "search-cores":
        if not query or not query.strip() or len(query) > 100:
            raise HTTPException(status_code=422, detail="Enter a board platform search term.")
        updated = _run_cli(
            [*index_arguments, "core", "update-index"],
            timeout=PACKAGE_TIMEOUT_SECONDS,
            track_download_label="تحديث فهرس منصات Arduino",
        )
        if updated["exit_code"] != 0:
            return updated
        result = _run_cli([*index_arguments, "core", "search", query.strip()], timeout=PACKAGE_TIMEOUT_SECONDS)
        result["output"] = "\n".join(filter(None, (updated["output"], result["output"])))[-MAX_OUTPUT_LENGTH:]
        return result
    if action == "search-libraries":
        if not query or not query.strip() or len(query) > 100:
            raise HTTPException(status_code=422, detail="Enter a library search term.")
        updated = _run_cli(
            ["lib", "update-index"],
            timeout=PACKAGE_TIMEOUT_SECONDS,
            track_download_label="تحديث فهرس مكتبات Arduino",
        )
        if updated["exit_code"] != 0:
            return updated
        result = _run_cli(
            ["--json", "lib", "search", "--omit-releases-details", query.strip()],
            output_limit=LIBRARY_SEARCH_OUTPUT_LIMIT,
        )
        raw_output = result["output"]
        result["libraries"] = _library_search_results(raw_output)
        if "Output truncated." in raw_output:
            search_output = "The search returned too many results. Enter a more specific search term."
        elif result["exit_code"] == 0:
            search_output = f"Found {len(result['libraries'])} matching libraries."
        else:
            search_output = raw_output[-MAX_OUTPUT_LENGTH:]
        result["output"] = "\n".join(filter(None, (updated["output"], search_output)))[-MAX_OUTPUT_LENGTH:]
        return result
    if action == "update-index":
        return _run_cli(
            [*index_arguments, "core", "update-index"],
            timeout=PACKAGE_TIMEOUT_SECONDS,
            track_download_label="تحديث فهرس منصات Arduino",
        )
    if action == "install-core":
        core = _require_value(identifier, "board platform identifier", PACKAGE_PATTERN)
        install_root = _require_selected_install_location()
        updated = _run_cli(
            [*index_arguments, "core", "update-index"],
            timeout=PACKAGE_TIMEOUT_SECONDS,
            track_download_label="تحديث فهرس منصات Arduino",
        )
        if updated["exit_code"] != 0:
            return updated
        installed = _run_cli(
            [*index_arguments, "core", "install", core],
            timeout=PACKAGE_TIMEOUT_SECONDS,
            track_download_label=f"تنزيل وتثبيت منصة {core}",
            track_install_root=install_root,
        )
        installed["output"] = "\n".join(filter(None, (updated["output"], installed["output"])))[-MAX_OUTPUT_LENGTH:]
        installed["core"] = core
        if installed["exit_code"] == 0:
            verification = _run_cli(
                [*index_arguments, "--json", "core", "list"],
                output_limit=CORE_LIST_OUTPUT_LIMIT,
            )
            installed["output"] = "\n".join(filter(None, (installed["output"], verification["output"])))[-MAX_OUTPUT_LENGTH:]
            if verification["exit_code"] != 0 or not _core_is_installed(verification["output"], core):
                installed["exit_code"] = verification["exit_code"] or 1
                installed["output"] += f"\nArduino CLI did not confirm installation of board platform {core}."
            else:
                installed["core_installed"] = True
        return installed
    if action == "install-library":
        library = _require_value(identifier, "library name", LIBRARY_PATTERN)
        _require_selected_install_location()
        updated = _run_cli(
            ["lib", "update-index"],
            timeout=PACKAGE_TIMEOUT_SECONDS,
            track_download_label="تحديث فهرس مكتبات Arduino",
        )
        if updated["exit_code"] != 0:
            return updated
        installed = _run_cli(
            ["lib", "install", library],
            timeout=PACKAGE_TIMEOUT_SECONDS,
            track_download_label=f"تنزيل وتثبيت مكتبة {library}",
        )
        installed["output"] = "\n".join(filter(None, (updated["output"], installed["output"])))[-MAX_OUTPUT_LENGTH:]
        return installed

    if action == "terminal-status":
        return {
            "exit_code": 0,
            "available": True,
            "supports_manual_commands": True,
            "allowed_commands": ["arduino-cli version", "arduino-cli core list", "arduino-cli board list", "arduino-cli lib list", "compile", "upload", "esptool erase-flash"],
            "output": "Terminal Arduino CLI prêt.",
            "timed_out": False,
        }

    if action == "terminal":
        if not command or not command.strip():
            raise HTTPException(status_code=422, detail="Entrez une commande Arduino CLI.")
        if len(command) > 2000:
            raise HTTPException(status_code=422, detail="La commande ne doit pas dépasser 2000 caractères.")
        try:
            tokens = shlex.split(command, posix=os.name != "nt")
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=f"Commande invalide: {exc}") from exc
        if not tokens:
            raise HTTPException(status_code=422, detail="Entrez une commande Arduino CLI.")
        executable_name = Path(tokens[0]).name.lower()
        if executable_name in {"arduino-cli", "arduino-cli.exe"}:
            tokens = tokens[1:]
        if not tokens:
            raise HTTPException(status_code=422, detail="Ajoutez une sous-commandes Arduino CLI.")
        allowed_prefixes = (
            ("version",), ("core", "list"), ("core", "search"), ("core", "update-index"),
            ("core", "install"), ("lib", "list"), ("lib", "search"), ("lib", "update-index"),
            ("lib", "install"), ("board", "list"), ("board", "listall"), ("compile",), ("upload",),
        )
        if not any(tuple(tokens[:len(prefix)]) == prefix for prefix in allowed_prefixes):
            raise HTTPException(status_code=422, detail="Commande Arduino CLI non autorisée dans le terminal intégré.")
        terminal_args = tokens
        if terminal_args[0] in {"compile", "upload"}:
            if not project_id or not re.fullmatch(r"[a-f0-9]{32}", project_id):
                raise HTTPException(status_code=422, detail="Ouvrez un projet de microcontrôleur valide.")
        result = _run_cli_with_retry(
            terminal_args,
            cwd=_project_directory(owner_id, project_id, MICROCONTROLLER_WORKSPACE_ROOT) if project_id else None,
            timeout=PACKAGE_TIMEOUT_SECONDS,
            track_download_label="Commande Arduino CLI manuelle" if terminal_args[:1] in (["core"], ["lib"]) else None,
            live_output_callback=live_output_callback,
            attempts=2,
        )
        result["output"] = (result.get("output") or "Commande Arduino CLI terminée.")[-MAX_OUTPUT_LENGTH:]
        return result

    if action == "erase-flash":
        target = _require_value(fqbn, "board FQBN", FQBN_PATTERN)
        chip_by_fqbn = {
            "esp32:esp32:esp32": "esp32",
            "esp32:esp32:esp32c3": "esp32c3",
        }
        chip = chip_by_fqbn.get(target)
        if chip is None:
            raise HTTPException(
                status_code=422,
                detail="Flash recovery currently supports the ESP32 Dev Module and ESP32-C3 Dev Module only.",
            )
        selected_port = _require_value(port, "serial port", PORT_PATTERN)
        install_root = _require_selected_install_location()
        tools_root = install_root / "data" / "packages" / "esp32" / "tools" / "esptool_py"
        if tools_root.is_symlink() or not tools_root.is_dir():
            raise HTTPException(status_code=409, detail="The ESP32 esptool package is not installed in the selected folder.")
        safe_tools_root = tools_root.resolve()
        if not safe_tools_root.is_relative_to(install_root.resolve()):
            raise HTTPException(status_code=400, detail="The ESP32 esptool path is outside the selected installation folder.")
        tool_candidates = []
        for version_directory in safe_tools_root.iterdir():
            if (
                version_directory.is_symlink()
                or not version_directory.is_dir()
                or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,3}", version_directory.name)
            ):
                continue
            executable = version_directory / ("esptool.exe" if os.name == "nt" else "esptool")
            if executable.is_symlink() or not executable.is_file():
                continue
            resolved_executable = executable.resolve()
            if resolved_executable.is_relative_to(safe_tools_root):
                version = tuple(int(part) for part in version_directory.name.split("."))
                tool_candidates.append((version, resolved_executable))
        if not tool_candidates:
            raise HTTPException(status_code=409, detail="A trusted ESP32 esptool executable was not found.")
        esptool = max(tool_candidates, key=lambda item: item[0])[1]
        try:
            process = subprocess.Popen(
                [str(esptool), "--chip", chip, "--port", selected_port, "erase-flash"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
            )
            try:
                output_bytes, _ = process.communicate(timeout=180)
            except subprocess.TimeoutExpired:
                process.kill()
                output_bytes, _ = process.communicate()
                return {
                    "exit_code": -1,
                    "timed_out": True,
                    "output": (output_bytes or b"").decode("utf-8", errors="replace")[-MAX_OUTPUT_LENGTH:]
                    + "\nESP32 flash erase timed out; the board may be partially erased.",
                }
        except OSError as exc:
            raise HTTPException(status_code=503, detail=f"Could not start ESP32 flash recovery: {exc}") from exc
        output = (output_bytes or b"").decode("utf-8", errors="replace")[-MAX_OUTPUT_LENGTH:]
        return {
            "exit_code": process.returncode,
            "timed_out": False,
            "output": output or ("ESP32 flash erased." if process.returncode == 0 else "ESP32 flash erase failed."),
        }

    if not project_id or not re.fullmatch(r"[a-f0-9]{32}", project_id):
        raise HTTPException(status_code=422, detail="Open a valid microcontroller project first.")
    target = _require_value(fqbn, "board FQBN", FQBN_PATTERN)
    selected_port = _require_value(port, "serial port", PORT_PATTERN) if action == "upload" else ""
    project_directory = _project_directory(owner_id, project_id, MICROCONTROLLER_WORKSPACE_ROOT)
    if project_directory.exists() and not project_directory.is_dir():
        raise HTTPException(status_code=400, detail="The microcontroller project path is not a directory.")
    project_directory.mkdir(parents=True, exist_ok=True)
    if files:
        _write_project_files(project_directory, files)

    sketch_directory = project_directory / "firmware"
    sketch_file = sketch_directory / "firmware.ino"
    if not sketch_file.is_file():
        raise HTTPException(status_code=422, detail="The project must contain firmware/firmware.ino.")

    if action in {"compile", "upload"}:
        core = ":".join(target.split(":")[:2])
        installed = _run_cli(
            [*index_arguments, "--json", "core", "list"],
            timeout=CLI_TIMEOUT_SECONDS,
            output_limit=CORE_LIST_OUTPUT_LIMIT,
        )
        if installed["exit_code"] != 0:
            return installed
        output_parts = []
        if not _core_is_installed(installed["output"], core):
            return {
                "exit_code": 1,
                "output": f"Board platform {core} is not installed. Choose an installation folder and approve installation before building or uploading.",
                "missing_core": True,
                "core": core,
                "timed_out": False,
            }

        build_directory = project_directory / "build"
        resolved_project = project_directory.resolve()
        if not build_directory.resolve().is_relative_to(resolved_project):
            raise HTTPException(status_code=400, detail="The firmware build directory cannot point outside the project.")
        compiled = _run_cli_with_retry(
            ["compile", "--fqbn", target, "--output-dir", str(build_directory), str(sketch_directory)],
            cwd=project_directory,
            timeout=PACKAGE_TIMEOUT_SECONDS,
            live_output_callback=live_output_callback,
        )
        if compiled["exit_code"] == 0:
            compiled["output"] = "تم البناء بنجاح."
        output_parts.append(compiled["output"])
        if compiled["exit_code"] != 0:
            compiled["output"] = "\n".join(filter(None, output_parts))[-MAX_OUTPUT_LENGTH:]
            return compiled
        if action == "compile":
            compiled["output"] = "\n".join(filter(None, output_parts))[-MAX_OUTPUT_LENGTH:]
            return compiled

        uploaded = _run_cli_with_retry(
            ["upload", "--fqbn", target, "--port", selected_port, "--input-dir", str(build_directory)],
            cwd=project_directory,
            timeout=PACKAGE_TIMEOUT_SECONDS,
            live_output_callback=live_output_callback,
        )
        upload_output = "\n".join(filter(None, output_parts + [uploaded.get("output", "")]))[-MAX_OUTPUT_LENGTH:]
        combined_upload_output = upload_output.lower()
        upload_markers = (
            "hard resetting",
            "leaving...",
            "leaving ",
            "hash of data verified",
            "writing at 0x",
            "wrote ",
            "avrdude done",
            "upload complete",
            "upload done",
            "done uploading",
            "verified",
        )
        built_artifacts = [
            artifact
            for artifact in build_directory.rglob("*")
            if artifact.is_file() and artifact.suffix.lower() in {".bin", ".hex", ".elf", ".uf2"}
        ]
        upload_confirmed = bool(
            uploaded.get("exit_code") == 0
            and built_artifacts
            and any(marker in combined_upload_output for marker in upload_markers)
        )
        if uploaded.get("exit_code") == 0 and not upload_confirmed:
            uploaded["exit_code"] = 1
            upload_output += "\nلم يؤكد Arduino CLI اكتمال الكتابة في البورد؛ لم تُعلن العملية ناجحة."
        elif upload_confirmed:
            upload_output += "\nتم التحقق من اكتمال عملية Upload بواسطة Arduino CLI."
        uploaded["output"] = upload_output
        uploaded["upload_confirmed"] = upload_confirmed
        uploaded["build_artifacts"] = [str(item.relative_to(build_directory)) for item in built_artifacts]
        return uploaded
