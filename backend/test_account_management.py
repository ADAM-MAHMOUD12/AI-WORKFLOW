import os
import sqlite3

import pytest
from fastapi.testclient import TestClient

import database
import main
import microcontroller_workspace
import programming_workspace


@pytest.fixture
def account_test_database(tmp_path, monkeypatch):
    database_path = tmp_path / "account-management.db"
    monkeypatch.setenv("TASKFLOW_DATABASE", os.fspath(database_path))
    database.initialize_database()
    with database.db_connection() as db:
        db.execute("UPDATE auth_settings SET value = '0' WHERE key = 'local_only'")
        db.execute("UPDATE auth_settings SET value = '1' WHERE key = 'multi_user_enabled'")
    return database_path


def test_database_initialization_migrates_existing_user_table(tmp_path, monkeypatch):
    database_path = tmp_path / "legacy-users.db"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            "CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, "
            "password_hash TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, "
            "created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
        )
    monkeypatch.setenv("TASKFLOW_DATABASE", os.fspath(database_path))

    database.initialize_database()

    with database.db_connection() as db:
        columns = {row["name"] for row in db.execute("PRAGMA table_info(users)").fetchall()}
    assert "is_blocked" in columns
    assert "block_note" in columns


def test_removing_account_deletes_its_microcontroller_workspace(account_test_database, tmp_path, monkeypatch):
    workspace_root = tmp_path / "microcontroller-workspaces"
    monkeypatch.setattr(microcontroller_workspace, "MICROCONTROLLER_WORKSPACE_ROOT", workspace_root)

    with TestClient(main.app) as client:
        admin_auth = register(client, "workspace-admin")
        user_auth = register(client, "workspace-user")
        users = client.get("/api/auth/admin/users", headers=admin_auth).json()
        user = next(account for account in users if account["username"] == "workspace-user")
        project_id = "d" * 32
        programming_workspace.initialize_project_workspace(
            user["id"],
            project_id,
            [{"path": "firmware/firmware.ino", "content": "void setup() {}\nvoid loop() {}\n"}],
            workspace_root,
        )

        deleted = client.delete(f"/api/auth/admin/users/{user['id']}", headers=admin_auth)

        assert deleted.status_code == 204
        assert programming_workspace.read_project_workspace(user["id"], project_id, workspace_root)["files"] == []


def test_microcontroller_workspace_api_scopes_projects_by_account(account_test_database, tmp_path, monkeypatch):
    workspace_root = tmp_path / "microcontroller-workspaces"
    monkeypatch.setattr(microcontroller_workspace, "MICROCONTROLLER_WORKSPACE_ROOT", workspace_root)
    monkeypatch.setattr(main, "request_is_loopback", lambda _request: True)
    project_id = "e" * 32
    files = [{"path": "firmware/firmware.ino", "content": "void setup() {}\nvoid loop() {}\n"}]

    with TestClient(main.app, base_url="http://127.0.0.1") as client:
        owner_auth = register(client, "project-owner")
        other_auth = register(client, "project-other")
        created = client.post(
            "/api/microcontrollers/workspace",
            json={"project_id": project_id, "files": files},
            headers=owner_auth,
        )
        owner_read = client.get(f"/api/microcontrollers/workspace/{project_id}", headers=owner_auth)
        other_read = client.get(f"/api/microcontrollers/workspace/{project_id}", headers=other_auth)

    assert created.status_code == 200
    assert owner_read.status_code == 200
    assert owner_read.json()["files"] == files
    assert other_read.status_code == 200
    assert other_read.json()["files"] == []
    assert not (tmp_path / "programming-workspaces").exists()


def register(client: TestClient, username: str):
    response = client.post(
        "/api/auth/register",
        json={"username": username, "password": "secure-test-password"},
    )
    assert response.status_code == 201
    result = response.json()
    return {"Authorization": f"Bearer {result['access_token']}"}


def test_admin_can_block_with_note_unblock_and_delete_user(account_test_database):
    with TestClient(main.app) as client:
        admin_auth = register(client, "admin-user")
        user_auth = register(client, "regular-user")
        users = client.get("/api/auth/admin/users", headers=admin_auth)
        assert users.status_code == 200
        user = next(account for account in users.json() if account["username"] == "regular-user")
        admin = next(account for account in users.json() if account["username"] == "admin-user")
        assert client.post(
            f"/api/auth/admin/users/{admin['id']}/block",
            json={"note": "Must remain administrator."},
            headers=admin_auth,
        ).status_code == 403
        assert client.delete(
            f"/api/auth/admin/users/{admin['id']}",
            headers=admin_auth,
        ).status_code == 403

        missing_note = client.post(
            f"/api/auth/admin/users/{user['id']}/block",
            json={"note": "   "},
            headers=admin_auth,
        )
        assert missing_note.status_code == 422

        blocked = client.post(
            f"/api/auth/admin/users/{user['id']}/block",
            json={"note": "Please contact the device administrator."},
            headers=admin_auth,
        )
        assert blocked.status_code == 200
        assert blocked.json()["is_blocked"] is True
        assert client.get("/api/auth/me", headers=user_auth).status_code == 401

        denied_login = client.post(
            "/api/auth/login",
            json={"username": "regular-user", "password": "secure-test-password"},
        )
        assert denied_login.status_code == 403
        assert "Please contact the device administrator." in denied_login.json()["detail"]

        unblocked = client.post(
            f"/api/auth/admin/users/{user['id']}/unblock",
            headers=admin_auth,
        )
        assert unblocked.status_code == 200
        assert unblocked.json()["is_blocked"] is False

        relogin = client.post(
            "/api/auth/login",
            json={"username": "regular-user", "password": "secure-test-password"},
        )
        assert relogin.status_code == 200
        user_auth = {"Authorization": f"Bearer {relogin.json()['access_token']}"}

        with database.db_connection() as db:
            db.execute(
                "INSERT INTO app_data (key, value_json, user_id) VALUES (?, ?, ?)",
                ("profile", "{}", user["id"]),
            )
            db.execute(
                "INSERT INTO providers (id, name, kind, base_url, model, encrypted_api_key, user_id) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                ("provider-test", "Test", "openai", "https://example.test", "model", "encrypted", user["id"]),
            )

        deleted = client.delete(
            f"/api/auth/admin/users/{user['id']}",
            headers=admin_auth,
        )
        assert deleted.status_code == 204
        assert client.get("/api/auth/me", headers=user_auth).status_code == 401

    with database.db_connection() as db:
        assert db.execute("SELECT COUNT(*) AS count FROM users WHERE id = ?", (user["id"],)).fetchone()["count"] == 0
        assert db.execute("SELECT COUNT(*) AS count FROM app_data WHERE user_id = ?", (user["id"],)).fetchone()["count"] == 0
        assert db.execute("SELECT COUNT(*) AS count FROM providers WHERE user_id = ?", (user["id"],)).fetchone()["count"] == 0


def test_admin_cannot_delete_last_admin_with_other_accounts(account_test_database):
    with TestClient(main.app) as client:
        admin_auth = register(client, "admin-user")
        register(client, "regular-user")
        response = client.delete("/api/auth/account", headers=admin_auth)
        assert response.status_code == 409
        assert client.get("/api/auth/me", headers=admin_auth).status_code == 200


def test_last_admin_can_delete_account_when_no_other_users_remain(account_test_database):
    with TestClient(main.app) as client:
        admin_auth = register(client, "admin-user")
        response = client.delete("/api/auth/account", headers=admin_auth)
        assert response.status_code == 204
        assert client.get("/api/auth/me", headers=admin_auth).status_code == 401
        assert client.get("/api/auth/status").json()["account_count"] == 0
