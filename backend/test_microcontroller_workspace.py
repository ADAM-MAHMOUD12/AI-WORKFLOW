import hashlib
import io
import json
import os
import time
import zipfile
from pathlib import Path

import pytest
from fastapi import HTTPException

import microcontroller_workspace
import programming_workspace
from download_progress import active_downloads


def test_microcontroller_workspace_isolated_from_programming_workspace(tmp_path):
    root = tmp_path / "microcontroller-workspaces"
    project_id = "a" * 32
    files = [{"path": "firmware/firmware.ino", "content": "void setup() {}\nvoid loop() {}\n"}]

    programming_workspace.initialize_project_workspace("account-one", project_id, files, root)

    project = programming_workspace.read_project_workspace("account-one", project_id, root)
    other_account = programming_workspace.read_project_workspace("account-two", project_id, root)

    assert project["files"] == files
    assert other_account["files"] == []
    assert not (tmp_path / "programming-workspaces").exists()


def test_deleting_account_removes_only_its_microcontroller_workspace(tmp_path, monkeypatch):
    root = tmp_path / "microcontroller-workspaces"
    monkeypatch.setattr(microcontroller_workspace, "MICROCONTROLLER_WORKSPACE_ROOT", root)
    project_id = "b" * 32
    files = [{"path": "firmware/firmware.ino", "content": "void setup() {}\nvoid loop() {}\n"}]
    programming_workspace.initialize_project_workspace("account-one", project_id, files, root)
    programming_workspace.initialize_project_workspace("account-two", project_id, files, root)

    microcontroller_workspace.delete_microcontroller_workspaces("account-one")

    assert programming_workspace.read_project_workspace("account-one", project_id, root)["files"] == []
    assert programming_workspace.read_project_workspace("account-two", project_id, root)["files"] == files


def test_status_explains_how_to_install_when_cli_is_missing(monkeypatch):
    monkeypatch.setattr(microcontroller_workspace.shutil, "which", lambda _name: None)
    monkeypatch.setattr(microcontroller_workspace, "_managed_arduino_cli", lambda: Path("missing-cli.exe"))

    result = microcontroller_workspace.run_microcontroller_action(None, "status", auto_install=False)

    assert result == {
        "available": False,
        "auto_install_allowed": False,
        "install_url": microcontroller_workspace.ARDUINO_CLI_URL,
    }


def test_status_downloads_stable_cli_automatically(monkeypatch, tmp_path):
    executable = tmp_path / "arduino-cli.exe"
    monkeypatch.setattr(microcontroller_workspace.shutil, "which", lambda _name: None)
    monkeypatch.setattr(microcontroller_workspace, "_managed_arduino_cli", lambda: executable)
    monkeypatch.setattr(
        microcontroller_workspace,
        "_install_arduino_cli",
        lambda: (executable, "1.6.0"),
    )
    monkeypatch.setattr(
        microcontroller_workspace,
        "_run_cli",
        lambda arguments: {"exit_code": 0, "output": "arduino-cli Version: 1.6.0", "timed_out": False},
    )

    result = microcontroller_workspace.run_microcontroller_action(None, "status")

    assert result["available"] is True
    assert result["auto_installed"] is True
    assert result["version"] == "1.6.0"


def test_parses_arduino_cli_transfer_progress_in_binary_units():
    progress = microcontroller_workspace._parse_cli_download_progress(
        "Downloading index: library_index.tar.bz2 1.25 MiB / 4.5 MiB"
    )

    assert progress == (1_310_720, 4_718_592, "index: library_index.tar.bz2")


def test_detects_installed_core_from_arduino_cli_installed_version_field():
    output = json.dumps({
        "platforms": [
            {
                "id": "esp32:esp32",
                "installed_version": "4.0.0",
                "latest_version": "4.0.0",
            },
        ],
    })

    assert microcontroller_workspace._core_is_installed(output, "esp32:esp32")


def test_identifies_cli_messages_that_reuse_cached_downloads():
    assert microcontroller_workspace._cached_download_detail(
        "Using cached package toolchain-esp32.zip"
    ) == "تخطي تنزيل الملف الموجود: Using cached package toolchain-esp32.zip"
    assert microcontroller_workspace._cached_download_detail(
        "Downloading package: toolchain-esp32.zip"
    ) is None


def test_live_output_entries_keep_running_and_append_lines():
    run_id = "1" * 32
    microcontroller_workspace.begin_microcontroller_live_run(run_id)
    microcontroller_workspace.append_microcontroller_live_output(run_id, "Downloading package\r\nInstalling package\r")

    state = microcontroller_workspace.get_microcontroller_live_run(run_id)

    assert state["found"] is True
    assert state["running"] is True
    assert state["lines"] == ["Downloading package", "Installing package"]


def test_manual_arduino_terminal_accepts_read_only_command(monkeypatch):
    monkeypatch.setattr(
        microcontroller_workspace,
        "_run_cli_with_retry",
        lambda arguments, **options: {
            "exit_code": 0,
            "output": "arduino-cli 1.6.0",
            "timed_out": False,
        },
    )

    result = microcontroller_workspace.run_microcontroller_action(
        None,
        "terminal",
        command="arduino-cli core list",
    )

    assert result["exit_code"] == 0
    assert result["output"] == "arduino-cli 1.6.0"


def test_manual_arduino_terminal_rejects_unapproved_command(monkeypatch):
    monkeypatch.setattr(
        microcontroller_workspace,
        "_run_cli_with_retry",
        lambda *_args, **_kwargs: pytest.fail("Unapproved terminal command must not run."),
    )

    with pytest.raises(HTTPException, match="non autorisée"):
        microcontroller_workspace.run_microcontroller_action(
            None,
            "terminal",
            command="powershell.exe Write-Host unsafe",
        )


def test_cli_download_progress_is_reported_while_process_runs(monkeypatch):
    class FakeStream:
        def __init__(self):
            self.chunks = iter((
                b"Downloading package: board-tools.zip 1.00 MiB / 4.00 MiB\r",
                b"Downloading package: board-tools.zip 2.00 MiB / 4.00 MiB\n",
            ))

        def read1(self, _size):
            return next(self.chunks, b"")

    class FakeProcess:
        def __init__(self, *_args, **_kwargs):
            self.stdout = FakeStream()
            self.returncode = 0

        def wait(self):
            return self.returncode

        def poll(self):
            return self.returncode

        def kill(self):
            self.returncode = -9

    monkeypatch.setattr(microcontroller_workspace.subprocess, "Popen", FakeProcess)
    monkeypatch.setattr(microcontroller_workspace, "_arduino_cli", lambda: "arduino-cli")
    monkeypatch.setattr(microcontroller_workspace, "_cli_environment", lambda: {})

    result = microcontroller_workspace._run_cli(
        ["core", "install", "esp32:esp32"],
        track_download_label="تنزيل منصة ESP32",
    )

    progress = next(item for item in active_downloads() if item["label"] == "تنزيل منصة ESP32")
    assert result["exit_code"] == 0
    assert progress["state"] == "complete"
    assert progress["bytes_downloaded"] == 4 * 1024 * 1024
    assert progress["bytes_total"] == 4 * 1024 * 1024
    assert progress["detail"] == "package: board-tools.zip"


def test_scans_partial_package_extraction_and_estimates_archive_size(tmp_path):
    install_root = tmp_path / "Arduino"
    archive_path = install_root / "downloads" / "packages" / "toolchain.zip"
    archive_path.parent.mkdir(parents=True)
    with zipfile.ZipFile(archive_path, "w") as archive:
        archive.writestr("toolchain/bin/compiler.exe", b"x" * 100)
    old_timestamp = time.time() - 120
    os.utime(archive_path, (old_timestamp, old_timestamp))

    extracted_file = install_root / "data" / "tmp" / "package-123" / "toolchain" / "bin" / "compiler.exe"
    extracted_file.parent.mkdir(parents=True)
    extracted_file.write_bytes(b"x" * 25)
    install_started_at = time.time() - 3

    extracted_bytes, package_name, file_count, package_names = microcontroller_workspace._scan_package_extraction(
        install_root,
        install_started_at,
    )
    recent_expected_bytes = microcontroller_workspace._estimate_recent_archive_extraction(
        install_root,
        install_started_at,
    )

    assert extracted_bytes == 25
    assert package_name == "toolchain"
    assert file_count == 1
    assert package_names == {"toolchain"}
    assert recent_expected_bytes == 0
    assert microcontroller_workspace._estimate_cached_package_extraction(
        install_root,
        package_names,
    ) == 100


def test_cli_compile_and_upload_retry_transient_failure(monkeypatch):
    calls = {"compile": 0, "upload": 0}

    def fake_run(arguments, **_options):
        action = arguments[0]
        calls[action] = calls.get(action, 0) + 1
        if calls[action] == 1:
            return {"exit_code": 1, "output": "temporary CLI failure", "timed_out": False}
        return {"exit_code": 0, "output": "ok", "timed_out": False}

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    compiled = microcontroller_workspace._run_cli_with_retry(["compile"], attempts=2)
    uploaded = microcontroller_workspace._run_cli_with_retry(["upload"], attempts=2)

    assert compiled["exit_code"] == 0
    assert uploaded["exit_code"] == 0
    assert calls == {"compile": 2, "upload": 2}


def test_installation_location_applies_one_selected_root_to_cli_directories(tmp_path, monkeypatch):
    root = tmp_path / "Arduino"
    root.mkdir()
    monkeypatch.setattr(microcontroller_workspace, "_selected_install_location", lambda: root)

    environment = microcontroller_workspace._cli_environment()

    assert environment["ARDUINO_DIRECTORIES_DATA"] == str(root / "data")
    assert environment["ARDUINO_DIRECTORIES_DOWNLOADS"] == str(root / "downloads")
    assert environment["ARDUINO_DIRECTORIES_USER"] == str(root / "user")


def test_installation_location_with_spaces_uses_space_free_cli_alias(tmp_path, monkeypatch):
    root = tmp_path / "Arduino Install"
    root.mkdir()
    alias = Path("T:\\")
    monkeypatch.setattr(microcontroller_workspace, "_selected_install_location", lambda: root)
    monkeypatch.setattr(microcontroller_workspace, "_arduino_cli_location", lambda _location: alias)

    environment = microcontroller_workspace._cli_environment()

    assert environment["ARDUINO_DIRECTORIES_DATA"] == str(alias / "data")
    assert environment["ARDUINO_DIRECTORIES_DOWNLOADS"] == str(alias / "downloads")
    assert environment["ARDUINO_DIRECTORIES_USER"] == str(alias / "user")


def test_installation_location_persists_existing_absolute_path(tmp_path, monkeypatch):
    folder = tmp_path / "Arduino"
    folder.mkdir()
    config_path = tmp_path / "arduino-install-location.json"
    monkeypatch.setattr(microcontroller_workspace, "INSTALL_LOCATION_CONFIG", config_path)

    result = microcontroller_workspace.run_microcontroller_action(
        None,
        "set-install-location",
        location_path=str(folder),
    )

    assert result == {
        "cancelled": False,
        "location": str(folder.resolve()),
        "location_selected": True,
    }
    assert microcontroller_workspace._selected_install_location() == folder.resolve()


def test_installation_location_rejects_missing_or_relative_paths(tmp_path, monkeypatch):
    config_path = tmp_path / "arduino-install-location.json"
    monkeypatch.setattr(microcontroller_workspace, "INSTALL_LOCATION_CONFIG", config_path)

    with pytest.raises(HTTPException, match="full absolute path"):
        microcontroller_workspace.run_microcontroller_action(
            None,
            "set-install-location",
            location_path="missing-folder",
        )

    assert not config_path.exists()


def test_package_install_requires_explicit_installation_folder(monkeypatch):
    monkeypatch.setattr(microcontroller_workspace, "_selected_install_location", lambda: None)
    monkeypatch.setattr(
        microcontroller_workspace,
        "_run_cli",
        lambda *_args, **_kwargs: pytest.fail("Installation must not start before a folder is selected."),
    )

    with pytest.raises(HTTPException, match="Choose an Arduino installation folder") as error:
        microcontroller_workspace.run_microcontroller_action(
            None,
            "install-core",
            identifier="arduino:avr",
        )

    assert error.value.status_code == 409


def test_check_platform_reports_missing_core_without_installing(monkeypatch):
    calls = []

    def fake_run(arguments, **_options):
        calls.append(arguments)
        return {"exit_code": 0, "output": '{"platforms":[]}', "timed_out": False}

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)
    monkeypatch.setattr(microcontroller_workspace, "_selected_install_location", lambda: None)

    result = microcontroller_workspace.run_microcontroller_action(
        None,
        "check-platform",
        fqbn="esp32:esp32:esp32",
    )

    assert calls == [["--json", "core", "list"]]
    assert result["core"] == "esp32:esp32"
    assert result["core_installed"] is False
    assert result["location_selected"] is False


def test_check_platform_parses_full_cli_json_when_board_listing_exceeds_default_output_limit(monkeypatch):
    calls = []
    platform_data = {
        "id": "esp32:esp32",
        "installed_version": "4.0.0",
        "latest_version": "4.0.0",
        "boards": [{"name": f"ESP32 board {index}", "fqbn": f"esp32:esp32:board_{index}"} for index in range(1200)],
    }

    def fake_run(arguments, **options):
        calls.append((arguments, options))
        return {
            "exit_code": 0,
            "output": json.dumps({"platforms": [platform_data]}),
            "timed_out": False,
        }

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    result = microcontroller_workspace.run_microcontroller_action(
        None,
        "check-platform",
        fqbn="esp32:esp32:esp32",
    )

    assert result["core_installed"] is True
    assert calls[0][1]["output_limit"] > microcontroller_workspace.MAX_OUTPUT_LENGTH


def test_erase_flash_uses_selected_esp32_tool_and_explicit_chip_and_port(tmp_path, monkeypatch):
    install_root = tmp_path / "Arduino"
    executable = install_root / "data" / "packages" / "esp32" / "tools" / "esptool_py" / "5.3.1" / "esptool.exe"
    executable.parent.mkdir(parents=True)
    executable.write_bytes(b"test esptool")
    monkeypatch.setattr(microcontroller_workspace, "_selected_install_location", lambda: install_root)

    calls = []

    class FakeProcess:
        returncode = 0

        def __init__(self, arguments, **options):
            calls.append((arguments, options))

        def communicate(self, timeout):
            assert timeout == 180
            return b"Flash erased", None

    monkeypatch.setattr(microcontroller_workspace.subprocess, "Popen", FakeProcess)

    result = microcontroller_workspace.run_microcontroller_action(
        None,
        "erase-flash",
        fqbn="esp32:esp32:esp32c3",
        port="COM3",
    )

    assert calls == [(
        [str(executable.resolve()), "--chip", "esp32c3", "--port", "COM3", "erase-flash"],
        {"stdin": microcontroller_workspace.subprocess.DEVNULL,
         "stdout": microcontroller_workspace.subprocess.PIPE,
         "stderr": microcontroller_workspace.subprocess.STDOUT},
    )]
    assert result == {"exit_code": 0, "timed_out": False, "output": "Flash erased"}


def test_erase_flash_rejects_non_esp32_boards_before_running_tool(monkeypatch):
    monkeypatch.setattr(
        microcontroller_workspace.subprocess,
        "Popen",
        lambda *_args, **_kwargs: pytest.fail("Unsupported boards must not invoke the flash eraser."),
    )

    with pytest.raises(HTTPException, match="supports the ESP32"):
        microcontroller_workspace.run_microcontroller_action(
            None,
            "erase-flash",
            fqbn="arduino:avr:uno",
            port="COM3",
        )


def test_auto_installer_verifies_official_archive_digest_and_extracts_only_cli(tmp_path, monkeypatch):
    executable_bytes = b"trusted-cli-binary"
    archive_buffer = io.BytesIO()
    with zipfile.ZipFile(archive_buffer, "w") as archive:
        archive.writestr("arduino-cli.exe", executable_bytes)
        archive.writestr("../outside.txt", b"must not be extracted")
    archive_bytes = archive_buffer.getvalue()
    asset_url = "https://github.com/arduino/arduino-cli/releases/download/v1.6.0/arduino-cli_1.6.0_Windows_64bit.zip"
    release = {
        "draft": False,
        "prerelease": False,
        "tag_name": "v1.6.0",
        "assets": [{
            "name": "arduino-cli_1.6.0_Windows_64bit.zip",
            "browser_download_url": asset_url,
            "digest": f"sha256:{hashlib.sha256(archive_bytes).hexdigest()}",
        }],
    }

    class FakeResponse(io.BytesIO):
        def __init__(self, data, url):
            super().__init__(data)
            self.url = url
            self.headers = {"Content-Length": str(len(data))}

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            self.close()

        def geturl(self):
            return self.url

    def fake_open(request, **_kwargs):
        if request.full_url == microcontroller_workspace.ARDUINO_CLI_RELEASE_API:
            return FakeResponse(json.dumps(release).encode(), request.full_url)
        if request.full_url == asset_url:
            return FakeResponse(archive_bytes, request.full_url)
        pytest.fail(f"Unexpected download URL: {request.full_url}")

    monkeypatch.setattr(microcontroller_workspace, "ARDUINO_CLI_ROOT", tmp_path / "installed")
    monkeypatch.setattr(microcontroller_workspace, "_release_asset_name", lambda: "64bit")
    monkeypatch.setattr(microcontroller_workspace.urllib.request, "urlopen", fake_open)

    executable, version = microcontroller_workspace._install_arduino_cli()

    assert version == "1.6.0"
    assert executable.read_bytes() == executable_bytes
    assert not (tmp_path / "outside.txt").exists()


def test_auto_installer_rejects_archive_digest_mismatch(tmp_path, monkeypatch):
    archive_buffer = io.BytesIO()
    with zipfile.ZipFile(archive_buffer, "w") as archive:
        archive.writestr("arduino-cli.exe", b"unverified")
    archive_bytes = archive_buffer.getvalue()
    asset_url = "https://github.com/arduino/arduino-cli/releases/download/v1.6.0/arduino-cli_1.6.0_Windows_64bit.zip"
    release = {
        "draft": False,
        "prerelease": False,
        "tag_name": "v1.6.0",
        "assets": [{
            "name": "arduino-cli_1.6.0_Windows_64bit.zip",
            "browser_download_url": asset_url,
            "digest": f"sha256:{'0' * 64}",
        }],
    }

    class FakeResponse(io.BytesIO):
        def __init__(self, data, url):
            super().__init__(data)
            self.url = url
            self.headers = {"Content-Length": str(len(data))}

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            self.close()

        def geturl(self):
            return self.url

    def fake_open(request, **_kwargs):
        data = json.dumps(release).encode() if request.full_url == microcontroller_workspace.ARDUINO_CLI_RELEASE_API else archive_bytes
        return FakeResponse(data, request.full_url)

    install_root = tmp_path / "installed"
    monkeypatch.setattr(microcontroller_workspace, "ARDUINO_CLI_ROOT", install_root)
    monkeypatch.setattr(microcontroller_workspace, "_release_asset_name", lambda: "64bit")
    monkeypatch.setattr(microcontroller_workspace.urllib.request, "urlopen", fake_open)

    with pytest.raises(HTTPException, match="SHA-256 verification failed"):
        microcontroller_workspace._install_arduino_cli()

    assert not install_root.exists()


def test_installing_core_updates_index_before_install(monkeypatch):
    calls = []
    monkeypatch.setattr(microcontroller_workspace, "_selected_install_location", lambda: Path.cwd())

    def fake_run(arguments, **_options):
        calls.append(arguments)
        output = '{"platforms":[{"id":"esp32:esp32","installed_version":"4.0.0","latest_version":"4.0.0"}]}' if arguments[-2:] == ["core", "list"] else "ok"
        return {"exit_code": 0, "output": output, "timed_out": False}

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    result = microcontroller_workspace.run_microcontroller_action(
        None,
        "install-core",
        identifier="esp32:esp32",
        additional_urls=[
            "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
        ],
    )

    assert calls == [
        [
            "--additional-urls",
            "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
            "core",
            "update-index",
        ],
        [
            "--additional-urls",
            "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
            "core",
            "install",
            "esp32:esp32",
        ],
        [
            "--additional-urls",
            "https://espressif.github.io/arduino-esp32/package_esp32_index.json",
            "--json",
            "core",
            "list",
        ],
    ]
    assert result["exit_code"] == 0
    assert result["core_installed"] is True


def test_installing_core_stops_when_index_update_fails(monkeypatch):
    calls = []
    monkeypatch.setattr(microcontroller_workspace, "_selected_install_location", lambda: Path.cwd())

    def fake_run(arguments, **_options):
        calls.append(arguments)
        return {"exit_code": 1, "output": "index unavailable", "timed_out": False}

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    result = microcontroller_workspace.run_microcontroller_action(
        None,
        "install-core",
        identifier="arduino:avr",
    )

    assert len(calls) == 1
    assert result["output"] == "index unavailable"


def test_installing_library_updates_index_and_preserves_spaces(monkeypatch):
    calls = []
    monkeypatch.setattr(microcontroller_workspace, "_selected_install_location", lambda: Path.cwd())

    def fake_run(arguments, **_options):
        calls.append(arguments)
        return {"exit_code": 0, "output": "", "timed_out": False}

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    result = microcontroller_workspace.run_microcontroller_action(
        None,
        "install-library",
        identifier="Adafruit SSD1306",
    )

    assert calls == [["lib", "update-index"], ["lib", "install", "Adafruit SSD1306"]]
    assert result["exit_code"] == 0


def test_searching_libraries_returns_structured_registry_results(monkeypatch):
    calls = []

    def fake_run(arguments, **_options):
        calls.append(arguments)
        if arguments == ["lib", "update-index"]:
            return {"exit_code": 0, "output": "index updated", "timed_out": False}
        return {
            "exit_code": 0,
            "output": json.dumps({"libraries": [{
                "name": "DHT sensor library",
                "latest": {
                    "version": "1.4.6",
                    "author": "Adafruit",
                    "sentence": "Unified sensor driver.",
                    "architectures": ["*"],
                },
                "paragraph": "x" * (microcontroller_workspace.MAX_OUTPUT_LENGTH + 1),
            }]}),
            "timed_out": False,
        }

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    result = microcontroller_workspace.run_microcontroller_action(None, "search-libraries", query="DHT")

    assert calls == [
        ["lib", "update-index"],
        ["--json", "lib", "search", "--omit-releases-details", "DHT"],
    ]
    assert result["libraries"] == [{
        "name": "DHT sensor library",
        "version": "1.4.6",
        "author": "Adafruit",
        "sentence": "Unified sensor driver.",
        "architectures": "*",
    }]
    assert len(result["output"]) <= microcontroller_workspace.MAX_OUTPUT_LENGTH


def test_rejects_unapproved_board_index_before_running_cli(monkeypatch):
    monkeypatch.setattr(
        microcontroller_workspace,
        "_run_cli",
        lambda *_args, **_kwargs: pytest.fail("Arduino CLI must not run for an unapproved index URL."),
    )

    with pytest.raises(HTTPException, match="supported board index URL") as error:
        microcontroller_workspace.run_microcontroller_action(
            None,
            "install-core",
            identifier="esp32:esp32",
            additional_urls=["https://example.invalid/package_index.json"],
        )

    assert error.value.status_code == 422


def test_compile_uses_project_workspace_and_argument_array(tmp_path, monkeypatch):
    project_id = "a" * 32
    workspace_root = tmp_path / "microcontroller-workspaces"
    monkeypatch.setattr(microcontroller_workspace, "MICROCONTROLLER_WORKSPACE_ROOT", workspace_root)
    calls = []

    def fake_run(
        arguments,
        *,
        cwd=None,
        timeout=microcontroller_workspace.CLI_TIMEOUT_SECONDS,
        output_limit=microcontroller_workspace.MAX_OUTPUT_LENGTH,
        live_output_callback=None,
    ):
        calls.append((arguments, cwd, timeout))
        if "core" in arguments and "list" in arguments:
            return {
                "exit_code": 0,
                "output": json.dumps({"platforms": [{"id": "arduino:avr", "installed": "1.8.6"}]}),
                "timed_out": False,
            }
        return {"exit_code": 0, "output": "compiled", "timed_out": False}

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    result = microcontroller_workspace.run_microcontroller_action(
        "account-1",
        "compile",
        project_id=project_id,
        files=[{"path": "firmware/firmware.ino", "content": "void setup() {}"}],
        fqbn="arduino:avr:uno",
    )

    expected_project = programming_workspace._project_directory("account-1", project_id, workspace_root)
    assert calls[0][0] == ["--json", "core", "list"]
    assert Path(calls[1][1]) == expected_project
    assert calls[1][0][:4] == [
        "compile",
        "--fqbn",
        "arduino:avr:uno",
        "--output-dir",
    ]
    assert str(expected_project / "firmware") in calls[1][0]
    assert (expected_project / "firmware" / "firmware.ino").is_file()
    assert result["exit_code"] == 0


def test_upload_requires_confirmation_markers_not_exit_code_alone(tmp_path, monkeypatch):
    project_id = "b" * 32
    workspace_root = tmp_path / "microcontroller-workspaces"
    monkeypatch.setattr(microcontroller_workspace, "MICROCONTROLLER_WORKSPACE_ROOT", workspace_root)

    def fake_run(arguments, **options):
        if "core" in arguments and "list" in arguments:
            return {"exit_code": 0, "output": json.dumps({"platforms": [{"id": "esp32:esp32", "installed_version": "4.0.0"}]}), "timed_out": False}
        if arguments[0] == "compile":
            build_directory = options["cwd"] / "build"
            build_directory.mkdir(parents=True, exist_ok=True)
            (build_directory / "firmware.bin").write_bytes(b"test firmware")
            return {"exit_code": 0, "output": "تم البناء بنجاح.", "timed_out": False}
        if arguments[0] == "upload":
            return {"exit_code": 0, "output": "Uploading . . .", "timed_out": False}
        pytest.fail(f"Unexpected Arduino CLI arguments: {arguments}")

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)
    monkeypatch.setattr(microcontroller_workspace, "_run_cli_with_retry", lambda arguments, **options: fake_run(arguments, **options))

    result = microcontroller_workspace.run_microcontroller_action(
        "account-1",
        "upload",
        project_id=project_id,
        files=[{"path": "firmware/firmware.ino", "content": "void setup(){}\nvoid loop(){}\n"}],
        fqbn="esp32:esp32:esp32",
        port="COM8",
    )

    assert result["exit_code"] != 0
    assert result["upload_confirmed"] is False
    assert "لم يؤكد" in result["output"]


def test_upload_accepts_verified_uploader_completion(tmp_path, monkeypatch):
    project_id = "c" * 32
    workspace_root = tmp_path / "microcontroller-workspaces"
    monkeypatch.setattr(microcontroller_workspace, "MICROCONTROLLER_WORKSPACE_ROOT", workspace_root)

    def fake_run(arguments, **options):
        if "core" in arguments and "list" in arguments:
            return {"exit_code": 0, "output": json.dumps({"platforms": [{"id": "esp32:esp32", "installed_version": "4.0.0"}]}), "timed_out": False}
        if arguments[0] == "compile":
            build_directory = options["cwd"] / "build"
            build_directory.mkdir(parents=True, exist_ok=True)
            (build_directory / "firmware.bin").write_bytes(b"test firmware")
            return {"exit_code": 0, "output": "تم البناء بنجاح.", "timed_out": False}
        if arguments[0] == "upload":
            return {"exit_code": 0, "output": "Writing at 0x00010000...\nHash of data verified\nHard resetting via RTS pin...", "timed_out": False}
        pytest.fail(f"Unexpected Arduino CLI arguments: {arguments}")

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)
    monkeypatch.setattr(microcontroller_workspace, "_run_cli_with_retry", lambda arguments, **options: fake_run(arguments, **options))

    result = microcontroller_workspace.run_microcontroller_action(
        "account-1",
        "upload",
        project_id=project_id,
        files=[{"path": "firmware/firmware.ino", "content": "void setup(){}\nvoid loop(){}\n"}],
        fqbn="esp32:esp32:esp32",
        port="COM8",
    )

    assert result["exit_code"] == 0
    assert result["upload_confirmed"] is True


def test_upload_stops_and_requests_approval_when_board_core_is_missing(tmp_path, monkeypatch):
    project_id = "f" * 32
    workspace_root = tmp_path / "microcontroller-workspaces"
    monkeypatch.setattr(microcontroller_workspace, "MICROCONTROLLER_WORKSPACE_ROOT", workspace_root)
    calls = []

    def fake_run(
        arguments,
        *,
        cwd=None,
        timeout=microcontroller_workspace.CLI_TIMEOUT_SECONDS,
        output_limit=microcontroller_workspace.MAX_OUTPUT_LENGTH,
    ):
        calls.append((arguments, cwd, timeout))
        if arguments == ["--json", "core", "list"]:
            return {"exit_code": 0, "output": '{"platforms":[]}', "timed_out": False}
        return pytest.fail("A missing board platform must not be installed without user approval.")

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    result = microcontroller_workspace.run_microcontroller_action(
        "account-1",
        "upload",
        project_id=project_id,
        files=[{"path": "firmware/firmware.ino", "content": "void setup() {}\nvoid loop() {}\n"}],
        fqbn="arduino:avr:uno",
        port="COM8",
    )

    assert [call[0] for call in calls] == [["--json", "core", "list"]]
    assert result["exit_code"] == 1
    assert result["missing_core"] is True
    assert result["core"] == "arduino:avr"


def test_upload_stops_before_flashing_when_compile_fails(tmp_path, monkeypatch):
    project_id = "1" * 32
    workspace_root = tmp_path / "microcontroller-workspaces"
    monkeypatch.setattr(microcontroller_workspace, "MICROCONTROLLER_WORKSPACE_ROOT", workspace_root)
    calls = []

    def fake_run(arguments, **_options):
        calls.append(arguments)
        if arguments == ["--json", "core", "list"]:
            return {"exit_code": 0, "output": '{"platforms":[{"id":"arduino:avr","installed":"1.8.6"}]}', "timed_out": False}
        return {"exit_code": 1, "output": "compile error", "timed_out": False}

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    result = microcontroller_workspace.run_microcontroller_action(
        None,
        "upload",
        project_id=project_id,
        files=[{"path": "firmware/firmware.ino", "content": "invalid"}],
        fqbn="arduino:avr:uno",
        port="COM3",
    )

    assert result["exit_code"] == 1
    assert "compile error" in result["output"]
    assert not any(arguments[0] == "upload" for arguments in calls)


def test_invalid_fqbn_is_rejected_without_running_a_shell(tmp_path, monkeypatch):
    project_id = "b" * 32
    monkeypatch.setattr(
        microcontroller_workspace,
        "MICROCONTROLLER_WORKSPACE_ROOT",
        tmp_path / "microcontroller-workspaces",
    )
    monkeypatch.setattr(
        microcontroller_workspace,
        "_run_cli",
        lambda *_args, **_kwargs: pytest.fail("Invalid FQBN must not invoke Arduino CLI."),
    )

    with pytest.raises(HTTPException, match="valid board FQBN"):
        microcontroller_workspace.run_microcontroller_action(
            None,
            "compile",
            project_id=project_id,
            files=[{"path": "firmware/firmware.ino", "content": "void setup() {}"}],
            fqbn="arduino:avr:uno; whoami",
        )


def test_invalid_upload_port_is_rejected_before_creating_workspace(tmp_path, monkeypatch):
    project_id = "c" * 32
    workspace_root = tmp_path / "microcontroller-workspaces"
    monkeypatch.setattr(microcontroller_workspace, "MICROCONTROLLER_WORKSPACE_ROOT", workspace_root)
    monkeypatch.setattr(
        microcontroller_workspace,
        "_run_cli",
        lambda *_args, **_kwargs: pytest.fail("Invalid serial port must not invoke Arduino CLI."),
    )

    with pytest.raises(HTTPException, match="valid serial port"):
        microcontroller_workspace.run_microcontroller_action(
            None,
            "upload",
            project_id=project_id,
            fqbn="arduino:avr:uno",
            port="COM3; whoami",
        )

    assert not programming_workspace._project_directory(None, project_id, workspace_root).exists()
