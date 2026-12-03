import os

import database
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient


@pytest.fixture
def mcp_test_database(tmp_path, monkeypatch):
    database_path = tmp_path / "mcp-account-scope.db"
    monkeypatch.setenv("TASKFLOW_DATABASE", os.fspath(database_path))
    monkeypatch.setenv("TASKFLOW_ENCRYPTION_KEY", Fernet.generate_key().decode())
    monkeypatch.setenv("TASKFLOW_ENV", "development")
    import main

    database.initialize_database()
    with database.db_connection() as db:
        db.execute("UPDATE auth_settings SET value = '0' WHERE key = 'local_only'")
        db.execute("UPDATE auth_settings SET value = '0' WHERE key = 'approval_required'")
        db.execute("UPDATE auth_settings SET value = '1' WHERE key = 'multi_user_enabled'")
    return main


def register(client: TestClient, username: str) -> dict[str, str]:
    response = client.post(
        "/api/auth/register",
        json={"username": username, "password": "secure-test-password"},
    )
    assert response.status_code == 201
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def test_mcp_connections_are_scoped_encrypted_and_removed_with_the_account(mcp_test_database):
    main = mcp_test_database
    with TestClient(main.app) as client:
        admin_headers = register(client, "mcp-admin")
        owner_headers = register(client, "mcp-owner")
        created = client.post(
            "/api/mcp/connections",
            headers=owner_headers,
            json={
                "name": "Local test",
                "transport": "http",
                "endpoint": "http://127.0.0.1:8000/mcp",
                "headers": {"Authorization": "Bearer private-mcp-token"},
            },
        )
        assert created.status_code == 201
        connection_id = created.json()["id"]
        assert "private-mcp-token" not in created.text

        assert client.get("/api/mcp/connections", headers=owner_headers).json()[0]["id"] == connection_id
        assert client.get("/api/mcp/connections", headers=admin_headers).json() == []
        assert client.delete(
            f"/api/mcp/connections/{connection_id}",
            headers=admin_headers,
        ).status_code == 404
        assert client.post(
            f"/api/mcp/connections/{connection_id}/call",
            headers=owner_headers,
            json={"tool_name": "not-loaded", "arguments": {}, "confirmed": False},
        ).status_code == 428

        with database.db_connection() as db:
            row = db.execute(
                "SELECT user_id, encrypted_headers_json FROM mcp_connections WHERE id = ?",
                (connection_id,),
            ).fetchone()
        admin = client.get("/api/auth/me", headers=admin_headers).json()["user"]
        owner = client.get("/api/auth/me", headers=owner_headers).json()["user"]
        assert row["user_id"] == owner["id"]
        assert row["user_id"] != admin["id"]
        assert "private-mcp-token" not in row["encrypted_headers_json"]
        assert main.decrypt_secret(row["encrypted_headers_json"]) == '{"Authorization": "Bearer private-mcp-token"}'

        assert client.delete("/api/auth/account", headers=owner_headers).status_code == 204
        with database.db_connection() as db:
            remaining = db.execute(
                "SELECT COUNT(*) AS count FROM mcp_connections WHERE user_id = ?",
                (owner["id"],),
            ).fetchone()["count"]
        assert remaining == 0
