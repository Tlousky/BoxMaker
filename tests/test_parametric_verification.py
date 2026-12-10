from __future__ import annotations

import math
from pathlib import Path
import re
import xml.etree.ElementTree as ET

from fastapi.testclient import TestClient
import pytest

from boxmaker.custom_boxes import JOINT_SPECS, LID_SPECS
from boxmaker.engine import (
    InvalidParameterError,
    get_generator_schema,
    list_generators,
    render_svg,
)
from boxmaker.models import ParamValue, RenderResult
from boxmaker.server import create_app

VALID_FIELD_KINDS = frozenset({"float", "int", "bool", "choice", "string", "textarea"})
_BAD_PATH_NUM_RE = re.compile(r"\b(?:nan|inf)\b", re.IGNORECASE)
_SAFE_FILENAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]*\.svg$")

_CATALOG = list_generators()
ALL_GENERATOR_IDS: tuple[str, ...] = tuple(g.id for g in _CATALOG.generators)
JOINT_TYPES: tuple[str, ...] = tuple(JOINT_SPECS)
LID_TYPES: tuple[str, ...] = tuple(LID_SPECS)
DIVIDER_GRIDS: tuple[tuple[int, int], ...] = ((0, 0), (2, 0), (0, 2), (2, 1), (3, 2))
MULTILINE_EXPECTED: tuple[tuple[str, str], ...] = (
    ("Desksign", "label"),
    ("FrontPanel", "layout"),
    ("GridfinityTrayLayout", "layout"),
    ("NightLightBox", "BackExtraHoles"),
    ("TrayLayout", "layout"),
    ("TypeTray", "label_text"),
)


def _sample_api_generator_ids() -> tuple[str, ...]:
    sampled: list[str] = []
    seen: set[str] = set()
    by_group: dict[str, str] = {}
    for summary in _CATALOG.generators:
        by_group.setdefault(summary.group, summary.id)
    for group in _CATALOG.groups:
        gid = by_group[group.id]
        if gid not in seen:
            sampled.append(gid)
            seen.add(gid)
    for gid in ("DividerBox", "TrayLayout", "GridfinityTrayLayout", "FrontPanel", "TypeTray", "Desksign", "NightLightBox"):
        if gid not in seen:
            sampled.append(gid)
            seen.add(gid)
    return tuple(sampled)


API_SAMPLED_GENERATOR_IDS: tuple[str, ...] = _sample_api_generator_ids()


def _assert_valid_render_result(result: RenderResult) -> None:
    root = ET.fromstring(result.svg)
    tag_name = root.tag.rsplit("}", 1)[-1]
    assert tag_name == "svg"

    vb_tokens = root.attrib.get("viewBox", "").replace(",", " ").split()
    assert len(vb_tokens) == 4, f"Missing/invalid viewBox on {result.generator_id}: {vb_tokens!r}"
    vb_nums = [float(tok) for tok in vb_tokens]
    assert all(math.isfinite(n) for n in vb_nums)
    assert vb_nums[2] > 0 and vb_nums[3] > 0

    assert math.isfinite(result.metrics.width_mm) and result.metrics.width_mm > 0
    assert math.isfinite(result.metrics.height_mm) and result.metrics.height_mm > 0
    assert result.metrics.path_count > 0
    assert _SAFE_FILENAME_RE.match(result.suggested_filename), (
        f"Unsafe suggested_filename: {result.suggested_filename!r}"
    )

    for elem in root.iter():
        if elem.tag.rsplit("}", 1)[-1] == "path":
            d_attr = elem.attrib.get("d", "")
            assert not _BAD_PATH_NUM_RE.search(d_attr), (
                f"Found NaN/Inf in path d for {result.generator_id}: {d_attr[:120]}"
            )


@pytest.fixture(scope="module")
def api_client(tmp_path_factory: pytest.TempPathFactory) -> TestClient:
    missing_web = tmp_path_factory.mktemp("api_web") / "missing_web"
    return TestClient(create_app(web_dir=missing_web))


def test_catalog_composition_and_custom_group_ordering() -> None:
    ids = set(ALL_GENERATOR_IDS)
    assert len(ids) >= 180
    assert {
        "DividerBox",
        "TrayLayout",
        "GridfinityTrayLayout",
        "TypeTray",
        "FrontPanel",
        "Desksign",
        "NightLightBox",
    }.issubset(ids)
    assert {"Edges", "TrayLayoutFile", "JigsawPuzzle", "Lamp"}.isdisjoint(ids)

    assert _CATALOG.groups[0].id == "Custom"
    assert _CATALOG.groups[0].title == "Custom Boxes"
    assert _CATALOG.groups[0].count >= 1
    assert sum(g.count for g in _CATALOG.groups) == len(_CATALOG.generators)


@pytest.mark.parametrize("generator_id", ALL_GENERATOR_IDS)
def test_generator_schema_and_default_renders(
    generator_id: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.chdir(tmp_path)

    schema = get_generator_schema(generator_id)
    assert schema.id == generator_id
    assert schema.parameter_groups

    seen_names: set[str] = set()
    fields_by_name = {}
    for group in schema.parameter_groups:
        assert group.fields
        for field in group.fields:
            assert field.name not in seen_names, f"Duplicate field {field.name} in {generator_id}"
            assert field.name not in {"help", "output", "format"}
            assert field.kind in VALID_FIELD_KINDS
            seen_names.add(field.name)
            fields_by_name[field.name] = field

            if field.kind == "bool":
                assert isinstance(field.default, bool)
            elif field.kind == "float":
                assert isinstance(field.default, float) and math.isfinite(field.default)
            elif field.kind == "int":
                assert isinstance(field.default, int) and not isinstance(field.default, bool)
            elif field.kind == "choice":
                assert isinstance(field.default, str)
                assert field.choices
                choice_vals = {c.value for c in field.choices}
                assert field.default in choice_vals
            else:
                assert isinstance(field.default, str)

    if schema.has_dimensions:
        for dim in ("x", "y", "h"):
            assert dim in fields_by_name
            assert fields_by_name[dim].kind in ("float", "int")

    res_empty = render_svg(generator_id, {})
    _assert_valid_render_result(res_empty)

    schema_defaults: dict[str, ParamValue] = {name: f.default for name, f in fields_by_name.items()}
    res_defaults = render_svg(generator_id, schema_defaults)
    _assert_valid_render_result(res_defaults)

    assert list(tmp_path.iterdir()) == [], f"{generator_id} created stray files in CWD"


@pytest.mark.parametrize(("generator_id", "field_name"), MULTILINE_EXPECTED)
def test_multiline_fields_classified_as_textarea(generator_id: str, field_name: str) -> None:
    schema = get_generator_schema(generator_id)
    fields = {f.name: f for g in schema.parameter_groups for f in g.fields}
    assert field_name in fields
    assert fields[field_name].kind == "textarea"


@pytest.mark.parametrize("generator_id", API_SAMPLED_GENERATOR_IDS)
def test_api_contract_across_groups_and_multiline_templates(
    api_client: TestClient,
    generator_id: str,
) -> None:
    schema_resp = api_client.get(f"/api/generators/{generator_id}")
    assert schema_resp.status_code == 200
    assert schema_resp.json()["id"] == generator_id

    render_resp = api_client.post(f"/api/generators/{generator_id}/render", json={"params": {}})
    assert render_resp.status_code == 200
    body = render_resp.json()
    _assert_valid_render_result(RenderResult.model_validate(body))

    svg_resp = api_client.post(f"/api/generators/{generator_id}/svg", json={"params": {}})
    assert svg_resp.status_code == 200
    assert svg_resp.headers["content-type"].startswith("image/svg+xml")
    assert ".svg" in svg_resp.headers["content-disposition"]
    ET.fromstring(svg_resp.text)


def test_divider_box_schema_exposes_single_lid_source_of_truth() -> None:
    schema = get_generator_schema("DividerBox")
    assert schema.group == "Custom"
    assert schema.has_dimensions is True

    fields = {f.name: f for g in schema.parameter_groups for f in g.fields}
    assert "Lid_style" not in fields
    assert fields["joint_type"].kind == "choice"
    assert {c.value for c in (fields["joint_type"].choices or [])} == set(JOINT_TYPES)
    assert fields["lid_type"].kind == "choice"
    assert {c.value for c in (fields["lid_type"].choices or [])} == set(LID_TYPES)
    assert fields["add_lid"].kind == "bool"
    assert fields["outside"].kind == "bool"


@pytest.mark.parametrize("joint_type", JOINT_TYPES)
@pytest.mark.parametrize("lid_type", LID_TYPES)
@pytest.mark.parametrize("add_lid", (False, True))
def test_divider_box_cartesian_joints_and_lids(
    joint_type: str,
    lid_type: str,
    add_lid: bool,
) -> None:
    result = render_svg(
        "DividerBox",
        {
            "joint_type": joint_type,
            "lid_type": lid_type,
            "add_lid": add_lid,
        },
    )
    _assert_valid_render_result(result)


@pytest.mark.parametrize("joint_type", JOINT_TYPES)
@pytest.mark.parametrize(("dividers_x", "dividers_y"), DIVIDER_GRIDS)
def test_divider_box_divider_grids(
    joint_type: str,
    dividers_x: int,
    dividers_y: int,
) -> None:
    result = render_svg(
        "DividerBox",
        {
            "joint_type": joint_type,
            "dividers_x": dividers_x,
            "dividers_y": dividers_y,
        },
    )
    _assert_valid_render_result(result)


@pytest.mark.parametrize("joint_type", JOINT_TYPES)
@pytest.mark.parametrize("outside", (True, False))
@pytest.mark.parametrize("divider_height_ratio", (0.2, 0.5, 1.0))
def test_divider_box_outside_and_divider_height_ratio(
    joint_type: str,
    outside: bool,
    divider_height_ratio: float,
) -> None:
    result = render_svg(
        "DividerBox",
        {
            "joint_type": joint_type,
            "outside": outside,
            "divider_height_ratio": divider_height_ratio,
        },
    )
    _assert_valid_render_result(result)


@pytest.mark.parametrize("joint_type", JOINT_TYPES)
def test_divider_box_monotonicity_dividers_increase_paths(joint_type: str) -> None:
    base = render_svg(
        "DividerBox",
        {"joint_type": joint_type, "dividers_x": 0, "dividers_y": 0, "add_lid": False},
    )
    for dx, dy in ((2, 0), (0, 2), (2, 1), (3, 2)):
        sub = render_svg(
            "DividerBox",
            {"joint_type": joint_type, "dividers_x": dx, "dividers_y": dy, "add_lid": False},
        )
        assert sub.metrics.path_count > base.metrics.path_count, (
            f"Expected dividers ({dx},{dy}) to increase path_count for {joint_type}: "
            f"{sub.metrics.path_count} <= {base.metrics.path_count}"
        )


@pytest.mark.parametrize("joint_type", JOINT_TYPES)
@pytest.mark.parametrize("lid_type", LID_TYPES)
def test_divider_box_monotonicity_lid_increases_complexity(
    joint_type: str,
    lid_type: str,
) -> None:
    without_lid = render_svg(
        "DividerBox",
        {"joint_type": joint_type, "lid_type": lid_type, "add_lid": False},
    )
    with_lid = render_svg(
        "DividerBox",
        {"joint_type": joint_type, "lid_type": lid_type, "add_lid": True},
    )
    area_without = without_lid.metrics.width_mm * without_lid.metrics.height_mm
    area_with = with_lid.metrics.width_mm * with_lid.metrics.height_mm
    assert with_lid.metrics.path_count > without_lid.metrics.path_count or area_with > area_without, (
        f"Expected add_lid=True to increase paths or area for {joint_type}/{lid_type}"
    )


@pytest.mark.parametrize("joint_type", JOINT_TYPES)
def test_divider_box_monotonicity_scaling_and_outside(joint_type: str) -> None:
    small = render_svg("DividerBox", {"joint_type": joint_type, "x": 120, "y": 90, "h": 50})
    medium = render_svg("DividerBox", {"joint_type": joint_type, "x": 180, "y": 130, "h": 70})
    large = render_svg("DividerBox", {"joint_type": joint_type, "x": 240, "y": 180, "h": 100})

    area_small = small.metrics.width_mm * small.metrics.height_mm
    area_medium = medium.metrics.width_mm * medium.metrics.height_mm
    area_large = large.metrics.width_mm * large.metrics.height_mm
    assert area_small < area_medium < area_large

    inside_dims = render_svg(
        "DividerBox",
        {"joint_type": joint_type, "x": 180, "y": 120, "h": 70, "outside": False},
    )
    outside_dims = render_svg(
        "DividerBox",
        {"joint_type": joint_type, "x": 180, "y": 120, "h": 70, "outside": True},
    )
    assert (
        inside_dims.metrics.width_mm * inside_dims.metrics.height_mm
        > outside_dims.metrics.width_mm * outside_dims.metrics.height_mm
    )


INVALID_DIVIDER_BOX_CASES: tuple[tuple[str, dict[str, ParamValue]], ...] = (
    ("x_zero", {"x": 0}),
    ("x_negative", {"x": -10}),
    ("y_zero", {"y": 0}),
    ("y_negative", {"y": -5}),
    ("h_zero", {"h": 0}),
    ("h_negative", {"h": -20}),
    ("dividers_x_negative", {"dividers_x": -1}),
    ("dividers_x_too_high", {"dividers_x": 21}),
    ("dividers_y_negative", {"dividers_y": -1}),
    ("dividers_y_too_high", {"dividers_y": 21}),
    ("ratio_below_min", {"divider_height_ratio": 0.1}),
    ("ratio_above_max", {"divider_height_ratio": 1.1}),
    ("ratio_zero", {"divider_height_ratio": 0.0}),
    ("invalid_joint_type", {"joint_type": "miter"}),
    ("invalid_lid_type", {"lid_type": "magnetic"}),
    ("inner_x_too_small", {"x": 5, "outside": True}),
    ("too_many_dividers_for_width", {"x": 30, "dividers_x": 10}),
    ("hidden_lid_style_rejected", {"Lid_style": "flat"}),
)


@pytest.mark.parametrize(("case_name", "bad_params"), INVALID_DIVIDER_BOX_CASES)
def test_divider_box_boundary_rejections(
    api_client: TestClient,
    case_name: str,
    bad_params: dict[str, ParamValue],
) -> None:
    with pytest.raises(InvalidParameterError):
        render_svg("DividerBox", bad_params)

    resp = api_client.post("/api/generators/DividerBox/render", json={"params": bad_params})
    assert resp.status_code == 400, f"Case {case_name} returned {resp.status_code}: {resp.text}"
    assert "detail" in resp.json()
