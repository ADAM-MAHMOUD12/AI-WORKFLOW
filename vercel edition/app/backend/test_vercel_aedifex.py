import os
import uuid

import pytest
from fastapi.testclient import TestClient

import database
import main


@pytest.fixture
def hosted_aedifex_database(tmp_path, monkeypatch):
    database_path = tmp_path / "aedifex-scenes.db"
    monkeypatch.setenv("TASKFLOW_DATABASE", os.fspath(database_path))
    database.initialize_database()
    monkeypatch.setattr(main, "IS_VERCEL", True)


def test_hosted_scene_crud_stays_in_sync_with_aedifex(
    hosted_aedifex_database, monkeypatch
):
    forwarded = []

    async def record_service_request(method, path, payload=None):
        forwarded.append((method, path, payload))
        return {"ok": True}

    monkeypatch.setattr(main, "aedifex_service_request", record_service_request)
    scene_id = f"scene-{uuid.uuid4().hex[:12]}"
    initial_graph = {
        "nodes": [{"id": "root", "type": "root"}],
        "rootNodeIds": ["root"],
    }

    with TestClient(main.app) as client:
        created = client.post(
            "/engine/3d/api/scenes",
            json={"id": scene_id, "name": "Hosted plan", "graph": initial_graph},
        )
        updated = client.put(
            f"/engine/3d/api/scenes/{scene_id}",
            json={
                "name": "Updated plan",
                "graph": {
                    "nodes": [{"id": "root", "type": "root"}, {"id": "wall", "type": "wall"}],
                    "rootNodeIds": ["root"],
                },
            },
        )
        deleted = client.delete(f"/engine/3d/api/scenes/{scene_id}")

    assert created.status_code == 201, created.text
    assert updated.status_code == 200, updated.text
    assert deleted.status_code == 204
    assert [(method, path) for method, path, _ in forwarded] == [
        ("POST", "api/scenes"),
        ("PUT", f"api/scenes/{scene_id}"),
        ("DELETE", f"api/scenes/{scene_id}"),
    ]
    assert forwarded[0][2]["graph"]["nodes"] == {"root": {"id": "root", "type": "root"}}
    with database.db_connection() as db:
        assert db.execute(
            "SELECT 1 FROM aedifex_scenes WHERE id = ?", (scene_id,)
        ).fetchone() is None
