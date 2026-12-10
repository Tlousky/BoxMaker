from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

FieldKind = Literal["float", "int", "bool", "choice", "string", "textarea"]
ParamValue = float | int | bool | str


class ChoiceOption(BaseModel):
    value: str
    label: str


class ParameterField(BaseModel):
    name: str
    label: str
    kind: FieldKind
    default: ParamValue
    help: str
    unit: str | None = None
    choices: list[ChoiceOption] | None = None
    group: str


class ParameterGroup(BaseModel):
    title: str
    collapsed_by_default: bool
    fields: list[ParameterField]


class GroupInfo(BaseModel):
    id: str
    title: str
    count: int


class GeneratorSummary(BaseModel):
    id: str
    name: str
    group: str
    group_title: str
    description: str
    has_dimensions: bool


class GeneratorCatalog(BaseModel):
    groups: list[GroupInfo]
    generators: list[GeneratorSummary]


class GeneratorSchema(GeneratorSummary):
    long_description: str
    parameter_groups: list[ParameterGroup]


class RenderRequest(BaseModel):
    params: dict[str, ParamValue] = Field(default_factory=dict)


class SvgMetrics(BaseModel):
    width_mm: float
    height_mm: float
    path_count: int
    group_count: int
    render_ms: float


class RenderResult(BaseModel):
    generator_id: str
    svg: str
    metrics: SvgMetrics
    suggested_filename: str
    cli_command: str
