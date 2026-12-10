from __future__ import annotations

from pathlib import Path
import xml.etree.ElementTree as ET

from fastapi.testclient import TestClient
import pytest

from boxmaker.engine import (
    GeneratorNotFoundError,
    InvalidParameterError,
    RenderError,
    get_generator_schema,
    list_generators,
    render_svg,
)
from boxmaker.server import create_app


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    return TestClient(create_app(web_dir=tmp_path / "missing_web"))


def test_health_endpoint(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["generator_count"] > 150


def test_catalog_lists_generators_and_groups(client: TestClient) -> None:
    response = client.get("/api/generators")
    assert response.status_code == 200
    catalog = response.json()

    generators = catalog["generators"]
    groups = catalog["groups"]
    assert len(generators) > 150

    ids = {g["id"] for g in generators}
    assert {"DividerBox", "ClosedBox", "UniversalBox", "TrayLayout"}.issubset(ids)
    assert {"Edges", "TrayLayoutFile", "JigsawPuzzle", "Lamp"}.isdisjoint(ids)

    assert groups[0]["id"] == "Custom"
    assert groups[0]["title"] == "Custom Boxes"
    assert sum(g["count"] for g in groups) == len(generators)
    group_ids = {g["id"] for g in groups}
    assert all(g["group"] in group_ids for g in generators)


def test_all_generator_schemas_extract_cleanly() -> None:
    catalog = list_generators()
    for summary in catalog.generators:
        schema = get_generator_schema(summary.id)
        assert schema.id == summary.id
        assert schema.parameter_groups
        for group in schema.parameter_groups:
            assert group.fields
            for field in group.fields:
                assert field.name not in {"help", "output", "format"}
                assert "[🛈]" not in field.help
                if field.kind == "bool":
                    assert isinstance(field.default, bool)
                elif field.kind == "float":
                    assert isinstance(field.default, float)
                elif field.kind == "int":
                    assert isinstance(field.default, int) and not isinstance(field.default, bool)
                elif field.kind == "choice":
                    assert field.choices
                    assert isinstance(field.default, str)
                elif field.kind in ("string", "textarea"):
                    assert isinstance(field.default, str)


def test_closed_box_schema(client: TestClient) -> None:
    response = client.get("/api/generators/ClosedBox")
    assert response.status_code == 200
    schema = response.json()

    assert schema["id"] == "ClosedBox"
    assert schema["has_dimensions"] is True

    groups_by_title = {g["title"]: g for g in schema["parameter_groups"]}
    assert "ClosedBox Settings" in groups_by_title
    assert "Default Settings" in groups_by_title
    assert groups_by_title["ClosedBox Settings"]["collapsed_by_default"] is False
    assert groups_by_title["Default Settings"]["collapsed_by_default"] is True

    fields = {
        f["name"]: f
        for g in schema["parameter_groups"]
        for f in g["fields"]
    }
    assert fields["x"]["kind"] == "float"
    assert fields["x"]["unit"] == "mm"
    assert fields["outside"]["kind"] == "bool"
    assert isinstance(fields["outside"]["default"], bool)
    assert fields["FingerJoint_finger"]["unit"] == "×t"
    assert "format" not in fields
    assert "output" not in fields
    assert "help" not in fields


def test_universal_box_edge_type_choices(client: TestClient) -> None:
    response = client.get("/api/generators/UniversalBox")
    assert response.status_code == 200
    schema = response.json()

    fields = {
        f["name"]: f
        for g in schema["parameter_groups"]
        for f in g["fields"]
    }
    top_edge = fields["top_edge"]
    assert top_edge["kind"] == "choice"
    assert isinstance(top_edge["default"], str)
    choices = top_edge["choices"]
    assert choices and len(choices) > 3
    choice_map = {c["value"]: c["label"] for c in choices}
    assert top_edge["default"] in choice_map
    assert " - " in choice_map["e"]


def test_render_closed_box_custom_dimensions_and_no_stray_file(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.chdir(tmp_path)

    response = client.post(
        "/api/generators/ClosedBox/render",
        json={"params": {"x": 120, "y": 90, "h": 60, "outside": True, "thickness": 3.0}},
    )
    assert response.status_code == 200
    body = response.json()

    assert body["generator_id"] == "ClosedBox"
    assert "<svg" in body["svg"]
    ET.fromstring(body["svg"])
    assert body["metrics"]["width_mm"] > 0
    assert body["metrics"]["height_mm"] > 0
    assert body["metrics"]["path_count"] > 0
    assert body["metrics"]["render_ms"] >= 0
    assert body["suggested_filename"] == "closedbox-120x90x60mm.svg"
    assert "ClosedBox" in body["cli_command"]
    assert not (tmp_path / "box.svg").exists()
    assert list(tmp_path.iterdir()) == []


def test_render_second_non_box_generators(client: TestClient) -> None:
    flex_resp = client.post("/api/generators/FlexBox2/render", json={"params": {"x": 100, "y": 80, "h": 40}})
    assert flex_resp.status_code == 200
    flex_body = flex_resp.json()
    assert "<svg" in flex_body["svg"]
    assert flex_body["metrics"]["width_mm"] > 0
    assert flex_body["metrics"]["path_count"] > 0
    assert flex_body["suggested_filename"] == "flexbox2-100x80x40mm.svg"

    burn_resp = client.post("/api/generators/BurnTest/render", json={"params": {}})
    assert burn_resp.status_code == 200
    burn_body = burn_resp.json()
    assert "<svg" in burn_body["svg"]
    assert burn_body["metrics"]["path_count"] > 0
    assert burn_body["suggested_filename"] == "burntest.svg"


def test_svg_download_endpoint(client: TestClient) -> None:
    response = client.post(
        "/api/generators/ClosedBox/svg",
        json={"params": {"x": 120, "y": 90, "h": 60}},
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("image/svg+xml")
    assert 'attachment; filename="closedbox-120x90x60mm.svg"' in response.headers["content-disposition"]
    assert "<svg" in response.text
    ET.fromstring(response.text)


def test_invalid_parameter_value_and_unknown_key_return_400(client: TestClient) -> None:
    bad_value = client.post(
        "/api/generators/ClosedBox/render",
        json={"params": {"x": "notanumber"}},
    )
    assert bad_value.status_code == 400
    assert "detail" in bad_value.json()

    unknown_key = client.post(
        "/api/generators/ClosedBox/render",
        json={"params": {"definitely_not_a_param": 42}},
    )
    assert unknown_key.status_code == 400
    assert "definitely_not_a_param" in unknown_key.json()["detail"]

    bad_choice = client.post(
        "/api/generators/UniversalBox/render",
        json={"params": {"top_edge": "z"}},
    )
    assert bad_choice.status_code == 400

    assert client.get("/api/health").status_code == 200


def test_unknown_generator_returns_404(client: TestClient) -> None:
    assert client.get("/api/generators/NoSuchBox999").status_code == 404
    assert client.post("/api/generators/NoSuchBox999/render", json={"params": {}}).status_code == 404
    assert client.post("/api/generators/NoSuchBox999/svg", json={"params": {}}).status_code == 404

    with pytest.raises(GeneratorNotFoundError):
        get_generator_schema("NoSuchBox999")
    with pytest.raises(InvalidParameterError):
        render_svg("ClosedBox", {"unknown_param": 1})


def test_tray_layout_renders_with_defaults_and_malformed_returns_422(client: TestClient) -> None:
    ok_resp = client.post("/api/generators/TrayLayout/render", json={"params": {}})
    assert ok_resp.status_code == 200
    ok_body = ok_resp.json()
    assert "<svg" in ok_body["svg"]
    assert ok_body["metrics"]["path_count"] > 0

    bad_resp = client.post(
        "/api/generators/TrayLayout/render",
        json={"params": {"layout": "not a valid tray"}},
    )
    assert bad_resp.status_code == 422
    assert "detail" in bad_resp.json()

    with pytest.raises(RenderError):
        render_svg("TrayLayout", {"layout": "not a valid tray"})


def test_static_web_dir_mounts_when_present(tmp_path: Path) -> None:
    web_dir = tmp_path / "web"
    web_dir.mkdir()
    (web_dir / "index.html").write_text("<h1>BoxMaker UI</h1>", encoding="utf-8")

    client = TestClient(create_app(web_dir=web_dir))
    index_resp = client.get("/")
    assert index_resp.status_code == 200
    assert "BoxMaker UI" in index_resp.text

    health_resp = client.get("/api/health")
    assert health_resp.status_code == 200
    assert health_resp.json()["status"] == "ok"
