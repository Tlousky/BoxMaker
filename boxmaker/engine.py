from __future__ import annotations

import argparse
from collections.abc import Callable, Mapping
import contextlib
from dataclasses import dataclass
from functools import lru_cache
import io
import re
import time
from types import MappingProxyType
import xml.etree.ElementTree as ET

import boxes
import boxes.generators
from boxes.generators.traylayout import TrayLayout, TrayLayoutFile
from boxes.robot import RobotArg
from boxes.servos import ServoArg

from boxmaker.custom_boxes import DividerBox
from boxmaker.models import (
    ChoiceOption,
    FieldKind,
    GeneratorCatalog,
    GeneratorSchema,
    GeneratorSummary,
    GroupInfo,
    ParameterField,
    ParameterGroup,
    ParamValue,
    RenderResult,
    SvgMetrics,
)

SKIPPED_DESTS = frozenset({"help", "output", "format"})
_CUSTOM_GROUPS: tuple[tuple[str, str], ...] = (("Custom", "Custom Boxes"),)
_CUSTOM_GENERATORS: tuple[type[boxes.Boxes], ...] = (DividerBox,)
_INFO_LINK_RE = re.compile(r"\s*\[🛈\]\([^)]*\)")
_WS_RE = re.compile(r"\s+")
_CAMEL_SPLIT_RE = re.compile(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=[a-zA-Z])(?=[0-9])")
_LENGTH_RE = re.compile(r"^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-zA-Z%]*)\s*$")
_UNIT_TO_MM: Mapping[str, float] = {
    "": 1.0,
    "mm": 1.0,
    "cm": 10.0,
    "in": 25.4,
    "pt": 25.4 / 72.0,
    "px": 25.4 / 96.0,
}


class GeneratorNotFoundError(LookupError):
    pass


class InvalidParameterError(ValueError):
    pass


class RenderError(RuntimeError):
    pass


@dataclass(frozen=True)
class _ClassifiedField:
    kind: FieldKind
    default: ParamValue
    choices: list[ChoiceOption] | None = None


@dataclass(frozen=True)
class _GeneratorEntry:
    cls: type[boxes.Boxes]
    summary: GeneratorSummary
    schema: GeneratorSchema
    fields_by_name: Mapping[str, ParameterField]
    blank_fallbacks: Mapping[str, str] = MappingProxyType({})


@dataclass(frozen=True)
class _Registry:
    entries: Mapping[str, _GeneratorEntry]
    catalog: GeneratorCatalog


def _classify_bool(act: argparse.Action) -> _ClassifiedField:
    default = act.type(act.default) if isinstance(act.default, str) else bool(act.default)
    return _ClassifiedField(kind="bool", default=default)


def _classify_edge_type(act: argparse.Action) -> _ClassifiedField:
    edge_type: boxes.ArgparseEdgeType = act.type
    names = edge_type.names
    options = [
        ChoiceOption(value=e, label=f"{e} - {names[e]}" if names.get(e) else e)
        for e in edge_type.edges
    ]
    return _ClassifiedField(kind="choice", default=str(act.default), choices=options)


def _classify_robot(act: argparse.Action) -> _ClassifiedField:
    robot_type: RobotArg = act.type
    options = [
        ChoiceOption(value=name, label=f"{name} - {desc.strip()}" if desc.strip() else name)
        for name, desc in robot_type.robotarms
    ]
    return _ClassifiedField(kind="choice", default=str(act.default), choices=options)


def _classify_servo(act: argparse.Action) -> _ClassifiedField:
    servo_type: ServoArg = act.type
    options = [ChoiceOption(value=s, label=s) for s in servo_type.servos]
    return _ClassifiedField(kind="choice", default=str(act.default), choices=options)


def _classify_choices(act: argparse.Action) -> _ClassifiedField:
    options = [ChoiceOption(value=str(c), label=str(c)) for c in (act.choices or ())]
    return _ClassifiedField(kind="choice", default=str(act.default), choices=options)


def _classify_float(act: argparse.Action) -> _ClassifiedField:
    return _ClassifiedField(kind="float", default=float(act.default))


def _classify_int(act: argparse.Action) -> _ClassifiedField:
    return _ClassifiedField(kind="int", default=int(act.default))


_CLASSIFIERS: tuple[tuple[Callable[[argparse.Action], bool], Callable[[argparse.Action], _ClassifiedField]], ...] = (
    (lambda a: isinstance(a.type, boxes.BoolArg), _classify_bool),
    (lambda a: isinstance(a.type, boxes.ArgparseEdgeType), _classify_edge_type),
    (lambda a: isinstance(a.type, RobotArg), _classify_robot),
    (lambda a: isinstance(a.type, ServoArg), _classify_servo),
    (lambda a: bool(a.choices), _classify_choices),
    (lambda a: a.type is float, _classify_float),
    (lambda a: a.type is int, _classify_int),
)


def _classify_action(
    act: argparse.Action,
    default_override: ParamValue | None = None,
) -> _ClassifiedField:
    for predicate, handler in _CLASSIFIERS:
        if predicate(act):
            return handler(act)
    default = "" if act.default is None else str(act.default)
    if default_override is not None:
        default = str(default_override)
    kind: FieldKind = "textarea" if "\n" in default else "string"
    return _ClassifiedField(kind=kind, default=default)


def _is_skipped_action(act: argparse.Action) -> bool:
    return act.dest in SKIPPED_DESTS or isinstance(act.type, argparse.FileType)


def _action_param_name(act: argparse.Action) -> str:
    for opt in act.option_strings:
        if opt.startswith("--"):
            return opt[2:]
    return act.dest


def _clean_help(raw: str | None) -> str:
    if not raw:
        return ""
    cleaned = _INFO_LINK_RE.sub("", raw).replace("**", "")
    return _WS_RE.sub(" ", cleaned).strip()


def _detect_unit(help_text: str) -> str | None:
    lower = help_text.lower()
    if "multiples of thickness" in lower or "multiple of thickness" in lower:
        return "×t"
    if "in mm" in lower:
        return "mm"
    return None


def _humanize_generator_name(cls_name: str) -> str:
    return _CAMEL_SPLIT_RE.sub(" ", cls_name)


def _humanize_field_label(param_name: str, group_title: str) -> str:
    raw = param_name
    if group_title.startswith("Settings for ") and "_" in raw:
        prefix, rest = raw.split("_", 1)
        if prefix and prefix[0].isupper():
            raw = rest
    words = [w for w in raw.split("_") if w]
    if not words:
        return param_name
    if len(words) == 1 and len(words[0]) == 1:
        return words[0].upper()
    return " ".join(w.capitalize() for w in words)


def _is_group_collapsed(title: str) -> bool:
    return title == "Default Settings" or title.startswith("Settings for ")


def _extract_descriptions(cls: type[boxes.Boxes], box: boxes.Boxes) -> tuple[str, str]:
    doc_lines = [line.strip() for line in (cls.__doc__ or "").splitlines() if line.strip()]
    long_desc = (getattr(box, "description", "") or "").strip()
    if doc_lines:
        short_desc = doc_lines[0]
    else:
        long_lines = [line.strip() for line in long_desc.splitlines() if line.strip()]
        short_desc = long_lines[0] if long_lines else ""
    return short_desc, long_desc


def _build_default_tray_layout() -> str:
    template = TrayLayout()
    template.parseArgs(["--format=svg"])
    layout_file = TrayLayoutFile()
    layout_file.fillDefault(list(template.sx), list(template.sy))
    return str(layout_file)


def _extract_entry(
    cls: type[boxes.Boxes],
    group_titles: Mapping[str, str],
    default_overrides: Mapping[str, ParamValue] = MappingProxyType({}),
    blank_fallbacks: Mapping[str, str] = MappingProxyType({}),
) -> _GeneratorEntry:
    box = cls()
    gen_id = cls.__name__
    group_id = getattr(box, "ui_group", "Misc") or "Misc"
    group_title = group_titles.get(group_id, group_id)
    short_desc, long_desc = _extract_descriptions(cls, box)
    hidden_params: frozenset[str] = frozenset(getattr(cls, "hidden_params", ()))

    param_groups: list[ParameterGroup] = []
    fields_by_name: dict[str, ParameterField] = {}

    for grp in box.argparser._action_groups:
        title = (grp.title or "").strip()
        fields: list[ParameterField] = []
        for act in grp._group_actions:
            if _is_skipped_action(act):
                continue
            name = _action_param_name(act)
            if name in hidden_params or name in fields_by_name:
                continue
            classified = _classify_action(act, default_overrides.get(name))
            help_text = _clean_help(act.help)
            field = ParameterField(
                name=name,
                label=_humanize_field_label(name, title),
                kind=classified.kind,
                default=classified.default,
                help=help_text,
                unit=_detect_unit(help_text),
                choices=classified.choices,
                group=title,
            )
            fields.append(field)
            fields_by_name[name] = field
        if fields:
            param_groups.append(
                ParameterGroup(
                    title=title,
                    collapsed_by_default=_is_group_collapsed(title),
                    fields=fields,
                )
            )

    has_dimensions = {"x", "y", "h"}.issubset(fields_by_name) and all(
        fields_by_name[k].kind in ("float", "int") for k in ("x", "y", "h")
    )
    summary = GeneratorSummary(
        id=gen_id,
        name=_humanize_generator_name(gen_id),
        group=group_id,
        group_title=group_title,
        description=short_desc,
        has_dimensions=has_dimensions,
    )
    schema = GeneratorSchema(
        **summary.model_dump(),
        long_description=long_desc,
        parameter_groups=param_groups,
    )
    return _GeneratorEntry(
        cls=cls,
        summary=summary,
        schema=schema,
        fields_by_name=MappingProxyType(fields_by_name),
        blank_fallbacks=MappingProxyType(dict(blank_fallbacks)),
    )


@lru_cache(maxsize=1)
def _get_registry() -> _Registry:
    boxes.Boxes.UI = "web"
    group_titles: dict[str, str] = {g.name: g.title for g in boxes.generators.ui_groups}
    for custom_id, custom_title in _CUSTOM_GROUPS:
        group_titles[custom_id] = custom_title

    raw_generators = boxes.generators.getAllBoxGenerators()
    # Deduplicate classes re-imported across generator modules by cls.__name__.
    unique_classes: dict[str, type[boxes.Boxes]] = {
        cls.__name__: cls
        for cls in raw_generators.values()
        if getattr(cls, "webinterface", True)
    }
    for custom_cls in _CUSTOM_GENERATORS:
        unique_classes[custom_cls.__name__] = custom_cls

    starter_tray_layout = _build_default_tray_layout()
    per_generator_fallbacks: Mapping[str, Mapping[str, str]] = {
        "TrayLayout": {"layout": starter_tray_layout},
    }

    entries: dict[str, _GeneratorEntry] = {}
    group_counts: dict[str, int] = {}
    for gen_id in sorted(unique_classes):
        fallbacks = per_generator_fallbacks.get(gen_id, {})
        entry = _extract_entry(
            unique_classes[gen_id],
            group_titles,
            default_overrides=fallbacks,
            blank_fallbacks=fallbacks,
        )
        entries[gen_id] = entry
        group_counts[entry.summary.group] = group_counts.get(entry.summary.group, 0) + 1

    ordered_groups: list[GroupInfo] = []
    seen_groups: set[str] = set()
    for custom_id, custom_title in _CUSTOM_GROUPS:
        count = group_counts.get(custom_id, 0)
        if count > 0:
            ordered_groups.append(GroupInfo(id=custom_id, title=custom_title, count=count))
            seen_groups.add(custom_id)

    for ui_group in boxes.generators.ui_groups:
        if ui_group.name in seen_groups:
            continue
        count = group_counts.get(ui_group.name, 0)
        if count > 0:
            ordered_groups.append(GroupInfo(id=ui_group.name, title=ui_group.title, count=count))
            seen_groups.add(ui_group.name)

    for extra_group in sorted(group_counts.keys() - seen_groups):
        ordered_groups.append(
            GroupInfo(
                id=extra_group,
                title=group_titles.get(extra_group, extra_group),
                count=group_counts[extra_group],
            )
        )

    catalog = GeneratorCatalog(
        groups=ordered_groups,
        generators=[entries[gid].summary for gid in sorted(entries)],
    )
    return _Registry(entries=MappingProxyType(entries), catalog=catalog)


def list_generators() -> GeneratorCatalog:
    return _get_registry().catalog


def get_generator_schema(generator_id: str) -> GeneratorSchema:
    entry = _get_registry().entries.get(generator_id)
    if entry is None:
        raise GeneratorNotFoundError(f"Unknown generator: {generator_id}")
    return entry.schema


def _format_cli_value(field: ParameterField, value: ParamValue) -> str:
    if field.kind == "bool":
        if isinstance(value, bool):
            return "1" if value else "0"
        if isinstance(value, int) and value in (0, 1):
            return str(value)
        if isinstance(value, str):
            lower = value.strip().lower()
            if lower in {"1", "true", "on", "yes"}:
                return "1"
            if lower in {"0", "false", "off", "no"}:
                return "0"
        raise InvalidParameterError(f"Invalid boolean value for '{field.name}': {value!r}")

    if field.kind in ("float", "int") and isinstance(value, bool):
        raise InvalidParameterError(f"Invalid {field.kind} value for '{field.name}': {value!r}")

    text = str(value)
    if field.kind == "choice" and field.choices is not None:
        valid = {c.value for c in field.choices}
        if text not in valid:
            raise InvalidParameterError(
                f"Invalid choice for '{field.name}': {text!r} (expected one of {', '.join(sorted(valid))})"
            )
    return text


def _build_cli_args(
    generator_id: str,
    entry: _GeneratorEntry,
    params: Mapping[str, ParamValue],
) -> list[str]:
    unknown = [key for key in params if key not in entry.fields_by_name]
    if unknown:
        raise InvalidParameterError(
            f"Unknown parameter(s) for {generator_id}: {', '.join(sorted(unknown))}"
        )

    cli_args: list[str] = []
    for key, value in params.items():
        field = entry.fields_by_name[key]
        cli_args.append(f"--{key}={_format_cli_value(field, value)}")
    cli_args.append("--format=svg")
    return cli_args


def _parse_svg_length_mm(raw: str | None) -> float | None:
    if not raw:
        return None
    match = _LENGTH_RE.match(raw)
    if not match:
        return None
    number = float(match.group(1))
    unit = match.group(2).lower()
    factor = _UNIT_TO_MM.get(unit)
    if factor is None:
        return None
    return number * factor


def _parse_svg_metrics(svg: str, render_ms: float) -> SvgMetrics:
    try:
        root = ET.fromstring(svg)
    except ET.ParseError as exc:
        raise RenderError(f"Generated invalid SVG: {exc}") from exc

    width_mm = _parse_svg_length_mm(root.attrib.get("width"))
    height_mm = _parse_svg_length_mm(root.attrib.get("height"))

    if width_mm is None or height_mm is None:
        view_box = root.attrib.get("viewBox", "").replace(",", " ").split()
        if len(view_box) == 4:
            try:
                vb_w = float(view_box[2])
                vb_h = float(view_box[3])
                if width_mm is None:
                    width_mm = vb_w
                if height_mm is None:
                    height_mm = vb_h
            except ValueError:
                pass

    path_count = 0
    group_count = 0
    for elem in root.iter():
        tag = elem.tag.rsplit("}", 1)[-1]
        if tag == "path":
            path_count += 1
        elif tag == "g":
            group_count += 1

    return SvgMetrics(
        width_mm=round(width_mm or 0.0, 2),
        height_mm=round(height_mm or 0.0, 2),
        path_count=path_count,
        group_count=group_count,
        render_ms=round(render_ms, 2),
    )


def _format_dim(value: float | int) -> str:
    num = float(value)
    if num.is_integer():
        return str(int(num))
    return f"{num:g}"


def _build_suggested_filename(generator_id: str, entry: _GeneratorEntry, box: boxes.Boxes) -> str:
    slug = generator_id.lower()
    if entry.summary.has_dimensions:
        x = getattr(box, "x", None)
        y = getattr(box, "y", None)
        h = getattr(box, "h", None)
        if all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (x, y, h)):
            return f"{slug}-{_format_dim(x)}x{_format_dim(y)}x{_format_dim(h)}mm.svg"
    return f"{slug}.svg"


def _apply_blank_fallbacks(
    entry: _GeneratorEntry,
    params: Mapping[str, ParamValue],
) -> dict[str, ParamValue]:
    effective = dict(params)
    for key, fallback in entry.blank_fallbacks.items():
        current = effective.get(key)
        if current is None or (isinstance(current, str) and not current.strip()):
            effective[key] = fallback
    return effective


def render_svg(
    generator_id: str,
    params: Mapping[str, ParamValue] | None = None,
) -> RenderResult:
    entry = _get_registry().entries.get(generator_id)
    if entry is None:
        raise GeneratorNotFoundError(f"Unknown generator: {generator_id}")

    effective_params = _apply_blank_fallbacks(entry, params or {})
    cli_args = _build_cli_args(generator_id, entry, effective_params)
    boxes.Boxes.UI = "web"
    box = entry.cls()

    started = time.perf_counter()
    stderr_buf = io.StringIO()
    box.argparser.exit_on_error = False
    try:
        with contextlib.redirect_stderr(stderr_buf):
            box.parseArgs(cli_args)
    except argparse.ArgumentError as exc:
        raise InvalidParameterError(str(exc)) from exc
    except SystemExit as exc:
        detail = stderr_buf.getvalue().strip() or f"Invalid arguments for {generator_id}"
        raise InvalidParameterError(detail) from exc

    validator = getattr(box, "validate_params", None)
    if callable(validator):
        try:
            validator()
        except ValueError as exc:
            raise InvalidParameterError(str(exc)) from exc

    # Snapshot filename before render(), since some generators mutate self.x/y/h in-place.
    suggested_filename = _build_suggested_filename(generator_id, entry, box)

    try:
        box.open()
        if callable(validator):
            try:
                validator()
            except ValueError as exc:
                raise InvalidParameterError(str(exc)) from exc
        box.render()
        data = box.close()
    except InvalidParameterError:
        raise
    except Exception as exc:
        raise RenderError(f"Failed to render {generator_id}: {exc}") from exc

    render_ms = (time.perf_counter() - started) * 1000.0
    if data is None:
        raise RenderError(f"Generator {generator_id} produced no output")

    raw_output = data.getvalue()
    svg = raw_output.decode("utf-8") if isinstance(raw_output, bytes) else str(raw_output)
    metrics = _parse_svg_metrics(svg, render_ms)

    return RenderResult(
        generator_id=generator_id,
        svg=svg,
        metrics=metrics,
        suggested_filename=suggested_filename,
        cli_command=str(box.metadata.get("cli", "")),
    )
