import asyncio
import os
from contextlib import asynccontextmanager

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

        listed_connection = client.get("/api/mcp/connections", headers=owner_headers).json()[0]
        assert listed_connection["id"] == connection_id
        assert listed_connection["enabled"] is False
        assert listed_connection["tool_count"] == 0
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


def test_selected_mcp_tools_are_returned_without_the_unselected_catalog_limit(mcp_test_database):
    main = mcp_test_database
    with TestClient(main.app) as client:
        owner_headers = register(client, "mcp-tools-owner")
        created = client.post(
            "/api/mcp/connections",
            headers=owner_headers,
            json={
                "name": "Large tool catalog",
                "transport": "http",
                "endpoint": "http://127.0.0.1:8000/mcp",
            },
        )
        assert created.status_code == 201
        connection_id = created.json()["id"]
        tools = [
            {
                "name": f"tool_{index}",
                "title": f"Tool {index}",
                "description": "description " * 35,
                "input_schema": {"type": "object", "properties": {"query": {"type": "string"}}},
            }
            for index in range(20)
        ]
        with main.db_connection() as db:
            db.execute(
                "UPDATE mcp_connections SET tools_json = ?, enabled = 1 WHERE id = ?",
                (main.json.dumps(tools, ensure_ascii=False), connection_id),
            )

        default_catalog = client.get("/api/mcp/tools", headers=owner_headers)
        assert default_catalog.status_code == 200
        assert len(default_catalog.json()["connections"][0]["tools"]) < len(tools)

        selected_catalog = client.get(
            "/api/mcp/tools",
            params=[("server_ids", connection_id)],
            headers=owner_headers,
        )
        assert selected_catalog.status_code == 200
        assert len(selected_catalog.json()["connections"][0]["tools"]) == len(tools)

        full_catalog = client.get(
            "/api/mcp/tools",
            params={"full": "true"},
            headers=owner_headers,
        )
        assert full_catalog.status_code == 200
        assert len(full_catalog.json()["connections"][0]["tools"]) == len(tools)

        other_user_headers = register(client, "mcp-tools-other")
        other_catalog = client.get(
            "/api/mcp/tools",
            params=[("server_ids", connection_id)],
            headers=other_user_headers,
        )
        assert other_catalog.status_code == 200
        assert other_catalog.json()["connections"] == []

        with main.db_connection() as db:
            db.execute(
                "UPDATE mcp_connections SET tools_json = ? WHERE id = ?",
                (main.json.dumps([{
                    "name": "large_tool",
                    "title": "Large tool",
                    "description": "x" * 70_000,
                    "input_schema": {"type": "object"},
                }]), connection_id),
            )
        expanded_catalog = client.get(
            "/api/mcp/tools",
            params={"full": "true"},
            headers=owner_headers,
        )
        assert expanded_catalog.status_code == 200
        assert len(expanded_catalog.json()["connections"][0]["tools"]) == 1
        assert len(expanded_catalog.json()["connections"][0]["tools"][0]["description"]) == 70_000

        with main.db_connection() as db:
            db.execute(
                "UPDATE mcp_connections SET tools_json = ? WHERE id = ?",
                (main.json.dumps([{
                    "name": "large_tool",
                    "title": "Large tool",
                    "description": "x" * (256 * 1024),
                    "input_schema": {"type": "object"},
                }]), connection_id),
            )
        too_large = client.get(
            "/api/mcp/tools",
            params={"full": "true"},
            headers=owner_headers,
        )
        assert too_large.status_code == 413
        assert "256 KB" in too_large.json()["detail"]


def test_canva_oauth_credentials_are_encrypted_on_the_account_connection(mcp_test_database):
    main = mcp_test_database
    with TestClient(main.app) as client:
        owner_headers = register(client, "mcp-canva-owner")
        created = client.post(
            "/api/mcp/connections",
            headers=owner_headers,
            json={
                "name": "Canva",
                "transport": "http",
                "endpoint": "https://mcp.canva.com/mcp",
            },
        )
        assert created.status_code == 201
        connection_id = created.json()["id"]
        storage = main.McpOAuthStorage(connection_id)
        token = main.OAuthToken(access_token="canva-access-secret", refresh_token="canva-refresh-secret")
        client_info = main.OAuthClientInformationFull(
            client_id="canva-client-id",
            client_secret="canva-client-secret",
        )

        asyncio.run(storage.set_tokens(token))
        asyncio.run(storage.set_client_info(client_info))

        with main.db_connection() as db:
            row = db.execute(
                "SELECT encrypted_oauth_json FROM mcp_connections WHERE id = ?",
                (connection_id,),
            ).fetchone()
        assert "canva-access-secret" not in row["encrypted_oauth_json"]
        assert "canva-refresh-secret" not in row["encrypted_oauth_json"]
        assert "canva-client-secret" not in row["encrypted_oauth_json"]
        assert asyncio.run(storage.get_tokens()).access_token == "canva-access-secret"
        assert asyncio.run(storage.get_client_info()).client_secret == "canva-client-secret"

        listed = client.get("/api/mcp/connections", headers=owner_headers)
        assert listed.status_code == 200
        assert listed.json()[0]["has_auth"] is True
        assert "canva-access-secret" not in listed.text


def test_canva_app_credentials_are_saved_encrypted_and_replace_old_tokens(mcp_test_database):
    main = mcp_test_database
    with TestClient(main.app, base_url="http://127.0.0.1", client=("127.0.0.1", 12345)) as client:
        owner_headers = register(client, "mcp-canva-app-owner")
        other_headers = register(client, "mcp-canva-app-other")
        created = client.post(
            "/api/mcp/connections",
            headers=owner_headers,
            json={
                "name": "Canva",
                "transport": "http",
                "endpoint": "https://mcp.canva.com/mcp",
            },
        )
        assert created.status_code == 201
        connection_id = created.json()["id"]
        storage = main.McpOAuthStorage(connection_id)
        asyncio.run(storage.set_tokens(main.OAuthToken(access_token="stale-access-token")))
        unauthorized = client.put(
            f"/api/mcp/connections/{connection_id}/canva-credentials",
            headers=other_headers,
            json={"client_id": "attacker-client", "client_secret": "attacker-secret"},
        )
        assert unauthorized.status_code == 404

        response = client.put(
            f"/api/mcp/connections/{connection_id}/canva-credentials",
            headers=owner_headers,
            json={"client_id": "canva-test-client", "client_secret": "canva-test-secret"},
        )

        assert response.status_code == 200
        assert response.json()["configured"] is True
        assert response.json()["redirect_uri"] == f"http://127.0.0.1:{main.API_PORT}/api/mcp/oauth/callback"
        assert response.json()["connection"]["canva_client_configured"] is True
        assert "canva-test-secret" not in response.text
        with main.db_connection() as db:
            row = db.execute(
                "SELECT encrypted_oauth_json FROM mcp_connections WHERE id = ?",
                (connection_id,),
            ).fetchone()
        assert "canva-test-client" not in row["encrypted_oauth_json"]
        assert "canva-test-secret" not in row["encrypted_oauth_json"]
        assert asyncio.run(storage.get_tokens()) is None
        client_info = asyncio.run(storage.get_client_info())
        assert client_info.client_id == "canva-test-client"
        assert client_info.client_secret == "canva-test-secret"
        assert client_info.token_endpoint_auth_method == "client_secret_basic"
        assert client_info.issuer == "https://www.canva.com"


def test_canva_oauth_requires_a_registered_canva_app(mcp_test_database):
    main = mcp_test_database
    with TestClient(main.app, base_url="http://127.0.0.1", client=("127.0.0.1", 12345)) as client:
        owner_headers = register(client, "mcp-canva-no-app-owner")
        created = client.post(
            "/api/mcp/connections",
            headers=owner_headers,
            json={
                "name": "Canva",
                "transport": "http",
                "endpoint": "https://mcp.canva.com/mcp",
            },
        )
        assert created.status_code == 201
        response = client.post(
            f"/api/mcp/connections/{created.json()['id']}/test",
            headers=owner_headers,
            json={"confirmed": True},
        )
        assert response.status_code == 503
        assert "Canva Developer Portal" in response.json()["detail"]


def test_legacy_canva_endpoint_uses_current_server_and_migrates_oauth_issuer(mcp_test_database):
    main = mcp_test_database
    with TestClient(main.app) as client:
        owner_headers = register(client, "mcp-canva-legacy-endpoint")
        created = client.post(
            "/api/mcp/connections",
            headers=owner_headers,
            json={
                "name": "Canva",
                "transport": "http",
                "endpoint": "https://mcp.canva.com/mcp",
            },
        )
        assert created.status_code == 201
        assert created.json()["endpoint"] == "https://api.canva.com/connect/v1/mcp"
        connection_id = created.json()["id"]
        storage = main.McpOAuthStorage(connection_id)
        client_info = main.OAuthClientInformationFull.model_validate({
            "client_id": "canva-test-client",
            "client_secret": "canva-test-secret",
            "token_endpoint_auth_method": "client_secret_basic",
            "redirect_uris": ["http://127.0.0.1:8000/api/mcp/oauth/callback"],
            "issuer": "https://mcp.canva.com",
        })
        asyncio.run(storage.set_client_info(client_info))
        asyncio.run(storage.set_tokens(main.OAuthToken(access_token="old-endpoint-token")))

        with main.db_connection() as db:
            row = db.execute("SELECT * FROM mcp_connections WHERE id = ?", (connection_id,)).fetchone()
        assert main.mcp_connection_config(row)["endpoint"] == "https://api.canva.com/connect/v1/mcp"
        storage.prepare_canva_client_info(main.mcp_canva_callback_uri())
        migrated_info = asyncio.run(storage.get_client_info())
        assert migrated_info.issuer == "https://www.canva.com"
        assert str(migrated_info.redirect_uris[0]) == main.mcp_canva_callback_uri()
        assert asyncio.run(storage.get_tokens()) is None


def test_canva_oauth_status_is_scoped_to_the_connection_owner(mcp_test_database):
    main = mcp_test_database
    with TestClient(main.app) as client:
        owner_headers = register(client, "mcp-canva-status-owner")
        other_headers = register(client, "mcp-canva-status-other")
        created = client.post(
            "/api/mcp/connections",
            headers=owner_headers,
            json={
                "name": "Canva",
                "transport": "http",
                "endpoint": "https://mcp.canva.com/mcp",
            },
        )
        assert created.status_code == 201
        connection_id = created.json()["id"]
        oauth_loop = asyncio.new_event_loop()
        callback = oauth_loop.create_future()
        main.MCP_OAUTH_CALLBACKS[connection_id] = {
            "callback": callback,
            "completion": oauth_loop.create_future(),
            "authorization_url": "https://www.canva.com/authorize?state=private",
        }
        try:
            owner_status = client.get(
                f"/api/mcp/connections/{connection_id}/oauth-status",
                headers=owner_headers,
            )
            assert owner_status.status_code == 200
            assert owner_status.json()["waiting"] is True
            assert owner_status.json()["authorization_url"] == "https://www.canva.com/authorize?state=private"

            other_status = client.get(
                f"/api/mcp/connections/{connection_id}/oauth-status",
                headers=other_headers,
            )
            assert other_status.status_code == 404
        finally:
            main.MCP_OAUTH_CALLBACKS.pop(connection_id, None)
            callback.cancel()
            oauth_loop.close()


@pytest.mark.parametrize(("oauth_succeeded", "expected_status"), [(True, 200), (False, 502)])
def test_canva_oauth_callback_waits_for_tool_loading_without_taskflow_session(
    mcp_test_database,
    oauth_succeeded,
    expected_status,
):
    main = mcp_test_database
    with TestClient(main.app, base_url="http://127.0.0.1", client=("127.0.0.1", 12345)) as client:
        owner_headers = register(client, "mcp-canva-callback-owner")
        created = client.post(
            "/api/mcp/connections",
            headers=owner_headers,
            json={
                "name": "Canva",
                "transport": "http",
                "endpoint": "https://mcp.canva.com/mcp",
            },
        )
        assert created.status_code == 201
        connection_id = created.json()["id"]
        oauth_loop = asyncio.new_event_loop()
        callback = oauth_loop.create_future()
        completion = oauth_loop.create_future()
        completion.set_result({
            "ok": oauth_succeeded,
            "error": "Canva rejected the OAuth token exchange (HTTP 400). Start the Canva connection again.",
        })
        main.MCP_OAUTH_CALLBACKS[connection_id] = {
            "callback": callback,
            "completion": completion,
            "authorization_url": None,
        }
        try:
            response = client.get(
                "/api/mcp/oauth/callback",
                params={"code": "canva-code", "state": "oauth-state"},
            )
            assert response.status_code == expected_status
            if oauth_succeeded:
                assert "tools are ready" in response.text
            else:
                assert "HTTP 400" in response.text
                assert response.headers["cache-control"] == "no-store"
            assert callback.result().code == "canva-code"
            assert callback.result().state == "oauth-state"
        finally:
            main.MCP_OAUTH_CALLBACKS.pop(connection_id, None)
            oauth_loop.close()


@pytest.mark.parametrize(
    ("error", "expected_detail"),
    [
        (RuntimeError("State parameter mismatch: private-state"), "invalid OAuth state"),
        (
            RuntimeError('Token exchange failed (400): {"error":"invalid_grant","error_description":"private details"}'),
            "HTTP 400, invalid_grant",
        ),
        (RuntimeError("Untrusted service detail containing credentials"), "RuntimeError"),
    ],
)
def test_canva_oauth_failure_details_are_useful_without_exposing_raw_errors(
    mcp_test_database,
    error,
    expected_detail,
):
    detail = mcp_test_database.mcp_oauth_failure_detail(error)

    assert expected_detail in detail
    assert "private-state" not in detail
    assert "credentials" not in detail
    assert "private details" not in detail


def test_canva_oauth_test_response_keeps_token_exchange_failure(mcp_test_database, monkeypatch):
    main = mcp_test_database
    with TestClient(main.app, base_url="http://127.0.0.1", client=("127.0.0.1", 12345)) as client:
        owner_headers = register(client, "mcp-canva-failure-owner")
        created = client.post(
            "/api/mcp/connections",
            headers=owner_headers,
            json={
                "name": "Canva",
                "transport": "http",
                "endpoint": "https://mcp.canva.com/mcp",
            },
        )
        assert created.status_code == 201
        connection_id = created.json()["id"]
        main.McpOAuthStorage(connection_id).set_canva_client_credentials(
            "canva-test-client",
            "canva-test-secret",
            main.mcp_canva_callback_uri(),
        )

        @asynccontextmanager
        async def fail_mcp_connection(config, auth_provider=None):
            raise main.MCPConnectionError("Token exchange failed (400): {\"error\":\"invalid_grant\"}")
            yield

        monkeypatch.setattr(main, "connect_mcp", fail_mcp_connection)
        response = client.post(
            f"/api/mcp/connections/{connection_id}/test",
            headers=owner_headers,
            json={"confirmed": True},
        )

        assert response.status_code == 502
        assert "HTTP 400, invalid_grant" in response.json()["detail"]
        assert "error_description" not in response.json()["detail"]
        assert connection_id not in main.MCP_OAUTH_CALLBACKS


def test_inactive_canva_callback_returns_conflict_without_requiring_session(mcp_test_database):
    main = mcp_test_database
    with TestClient(main.app, base_url="http://127.0.0.1", client=("127.0.0.1", 12345)) as client:
        response = client.get(
            "/api/mcp/oauth/callback",
            params={"code": "stale-code", "state": "stale-state"},
        )
        assert response.status_code == 409
        assert "No active MCP authorization" in response.json()["detail"]


def test_microcontroller_launch_uses_account_workspace_and_admin_policy(mcp_test_database, monkeypatch):
    main = mcp_test_database
    launches = []

    def fake_launch(owner_id, project_id, workspace_root=None):
        launches.append((owner_id, project_id, workspace_root))
        return {"launched": True}

    monkeypatch.setattr(main, "launch_vscode_project", fake_launch)
    monkeypatch.setattr(main, "request_is_loopback", lambda _request: True)
    with TestClient(main.app, base_url="http://127.0.0.1", client=("127.0.0.1", 12345)) as client:
        admin_headers = register(client, "microcontroller-launch-admin")
        user_headers = register(client, "microcontroller-launch-user")
        project_id = "a" * 32

        denied = client.post(
            f"/api/microcontrollers/launch-vscode/{project_id}",
            headers=user_headers,
        )
        assert denied.status_code == 403

        opened = client.post(
            f"/api/microcontrollers/launch-vscode/{project_id}",
            headers=admin_headers,
        )
        assert opened.status_code == 200
        assert opened.json()["launched"] is True
