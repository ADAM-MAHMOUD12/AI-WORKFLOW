from pathlib import Path

import pytest
from fastapi import HTTPException

import microcontroller_workspace
import programming_workspace


def test_status_explains_how_to_install_when_cli_is_missing(monkeypatch):
    monkeypatch.setattr(microcontroller_workspace.shutil, "which", lambda _name: None)

    result = microcontroller_workspace.run_microcontroller_action(None, "status")

    assert result == {
        "available": False,
        "install_url": microcontroller_workspace.ARDUINO_CLI_URL,
    }


def test_installing_core_updates_index_before_install(monkeypatch):
    calls = []

    def fake_run(arguments, **_options):
        calls.append(arguments)
        return {"exit_code": 0, "output": "ok", "timed_out": False}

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
    ]
    assert result["exit_code"] == 0
    assert result["output"] == "ok\nok"


def test_installing_core_stops_when_index_update_fails(monkeypatch):
    calls = []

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
    monkeypatch.setattr(programming_workspace, "WORKSPACE_ROOT", tmp_path)
    calls = []

    def fake_run(arguments, *, cwd, timeout):
        calls.append((arguments, cwd, timeout))
        return {"exit_code": 0, "output": "compiled", "timed_out": False}

    monkeypatch.setattr(microcontroller_workspace, "_run_cli", fake_run)

    result = microcontroller_workspace.run_microcontroller_action(
        "account-1",
        "compile",
        project_id=project_id,
        files=[{"path": "firmware/firmware.ino", "content": "void setup() {}"}],
        fqbn="arduino:avr:uno",
    )

    expected_project = programming_workspace._project_directory("account-1", project_id)
    assert Path(calls[0][1]) == expected_project
    assert calls[0][0][:4] == [
        "compile",
        "--fqbn",
        "arduino:avr:uno",
        "--output-dir",
    ]
    assert str(expected_project / "firmware") in calls[0][0]
    assert (expected_project / "firmware" / "firmware.ino").is_file()
    assert result["exit_code"] == 0


def test_invalid_fqbn_is_rejected_without_running_a_shell(tmp_path, monkeypatch):
    project_id = "b" * 32
    monkeypatch.setattr(programming_workspace, "WORKSPACE_ROOT", tmp_path)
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
    monkeypatch.setattr(programming_workspace, "WORKSPACE_ROOT", tmp_path)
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

    assert not programming_workspace._project_directory(None, project_id).exists()
