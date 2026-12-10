from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Mapping

from boxes import boolarg, edges, lids
from boxes.lids import _TopEdge


@dataclass(frozen=True)
class JointSpec:
    front_back_side: str
    left_right_side: str
    wall_bottom: str
    bottom_edges: str
    divider_side: str
    divider_bottom: str
    use_finger_holes: bool


@dataclass(frozen=True)
class LidSpec:
    top_edge: str
    uses_draw_lid: bool
    lid_style: str
    ignore_widths: tuple[int, ...]


@dataclass(frozen=True)
class _ResolvedGeometry:
    x: float
    y: float
    h: float
    div_h: float
    sx: list[float]
    sy: list[float]
    joint: JointSpec
    lid: LidSpec


JOINT_SPECS: Mapping[str, JointSpec] = {
    "finger": JointSpec(
        front_back_side="F",
        left_right_side="f",
        wall_bottom="F",
        bottom_edges="ffff",
        divider_side="f",
        divider_bottom="f",
        use_finger_holes=True,
    ),
    "dovetail": JointSpec(
        front_back_side="d",
        left_right_side="D",
        wall_bottom="F",
        bottom_edges="ffff",
        divider_side="f",
        divider_bottom="f",
        use_finger_holes=True,
    ),
    "straight": JointSpec(
        front_back_side="e",
        left_right_side="e",
        wall_bottom="e",
        bottom_edges="eeee",
        divider_side="e",
        divider_bottom="e",
        use_finger_holes=False,
    ),
}

LID_SPECS: Mapping[str, LidSpec] = {
    "flat": LidSpec(top_edge="e", uses_draw_lid=False, lid_style="flat", ignore_widths=(1, 6)),
    "hinged": LidSpec(top_edge="i", uses_draw_lid=True, lid_style="none", ignore_widths=(1, 3, 4, 6)),
    "sliding": LidSpec(top_edge="L", uses_draw_lid=True, lid_style="none", ignore_widths=(1, 6)),
    "chest": LidSpec(top_edge="e", uses_draw_lid=False, lid_style="chest", ignore_widths=(1, 6)),
    "overthetop": LidSpec(top_edge="e", uses_draw_lid=False, lid_style="overthetop", ignore_widths=(1, 6)),
    "ontop": LidSpec(top_edge="e", uses_draw_lid=False, lid_style="ontop", ignore_widths=(1, 6)),
    "flatbrim": LidSpec(top_edge="e", uses_draw_lid=False, lid_style="flatbrim", ignore_widths=(1, 6)),
    "flatfang": LidSpec(top_edge="e", uses_draw_lid=False, lid_style="flatfang", ignore_widths=(1, 6)),
}

NO_LID_SPEC = LidSpec(top_edge="e", uses_draw_lid=False, lid_style="none", ignore_widths=(1, 6))

MAX_DIVIDERS = 20
MIN_DIVIDER_HEIGHT_RATIO = 0.2
MAX_DIVIDER_HEIGHT_RATIO = 1.0


class DividerBox(_TopEdge):
    """Custom divider box with configurable compartments, joints, and lid"""

    ui_group = "Custom"
    webinterface = True
    hidden_params: frozenset[str] = frozenset({"Lid_style"})

    def __init__(self) -> None:
        super().__init__()
        self.addSettingsArgs(edges.FingerJointSettings)
        self.addSettingsArgs(edges.DoveTailSettings)
        self.addSettingsArgs(edges.HingeSettings, outset=True)
        self.addSettingsArgs(edges.SlideOnLidSettings)
        self.addSettingsArgs(lids.LidSettings)

        self.argparser.add_argument(
            "--x",
            action="store",
            type=float,
            default=180.0,
            help="overall width in mm (unless outside unchecked)",
        )
        self.argparser.add_argument(
            "--y",
            action="store",
            type=float,
            default=120.0,
            help="overall depth in mm (unless outside unchecked)",
        )
        self.argparser.add_argument(
            "--h",
            action="store",
            type=float,
            default=70.0,
            help="overall height in mm (unless outside unchecked)",
        )
        self.argparser.add_argument(
            "--outside",
            action="store",
            type=boolarg,
            default=True,
            help="treat dimensions as outside measurements",
        )
        self.argparser.add_argument(
            "--dividers_x",
            action="store",
            type=int,
            default=2,
            help="number of internal dividers along X (creates dividers_x + 1 columns)",
        )
        self.argparser.add_argument(
            "--dividers_y",
            action="store",
            type=int,
            default=1,
            help="number of internal dividers along Y (creates dividers_y + 1 rows)",
        )
        self.argparser.add_argument(
            "--divider_height_ratio",
            action="store",
            type=float,
            default=1.0,
            help="divider height as fraction of inner box height (0.2 to 1.0)",
        )
        self.argparser.add_argument(
            "--joint_type",
            action="store",
            type=str,
            default="finger",
            choices=tuple(JOINT_SPECS),
            help="corner and wall joint style",
        )
        self.argparser.add_argument(
            "--add_lid",
            action="store",
            type=boolarg,
            default=True,
            help="include a lid in the laser cut layout",
        )
        self.argparser.add_argument(
            "--lid_type",
            action="store",
            type=str,
            default="flat",
            choices=tuple(LID_SPECS),
            help="lid mechanism style when add_lid is enabled",
        )

    def _validate_raw_params(self) -> None:
        for name in ("x", "y", "h", "thickness"):
            val = getattr(self, name)
            if not isinstance(val, (int, float)) or isinstance(val, bool) or not math.isfinite(val) or val <= 0:
                raise ValueError(f"Parameter '{name}' must be a finite positive number (got {val!r})")

        for name in ("dividers_x", "dividers_y"):
            val = getattr(self, name)
            if not isinstance(val, int) or isinstance(val, bool) or not (0 <= val <= MAX_DIVIDERS):
                raise ValueError(
                    f"Parameter '{name}' must be an integer between 0 and {MAX_DIVIDERS} (got {val!r})"
                )

        ratio = self.divider_height_ratio
        if (
            not isinstance(ratio, (int, float))
            or isinstance(ratio, bool)
            or not math.isfinite(ratio)
            or not (MIN_DIVIDER_HEIGHT_RATIO <= ratio <= MAX_DIVIDER_HEIGHT_RATIO)
        ):
            raise ValueError(
                f"Parameter 'divider_height_ratio' must be between "
                f"{MIN_DIVIDER_HEIGHT_RATIO} and {MAX_DIVIDER_HEIGHT_RATIO} (got {ratio!r})"
            )

        if self.joint_type not in JOINT_SPECS:
            raise ValueError(f"Unsupported joint_type: {self.joint_type!r}")
        if self.lid_type not in LID_SPECS:
            raise ValueError(f"Unsupported lid_type: {self.lid_type!r}")

    def _resolve_geometry(self) -> _ResolvedGeometry:
        self._validate_raw_params()

        joint = JOINT_SPECS[self.joint_type]
        lid = LID_SPECS[self.lid_type] if self.add_lid else NO_LID_SPEC
        t = self.thickness

        x, y, h = float(self.x), float(self.y), float(self.h)
        if self.outside:
            x = self.adjustSize(x)
            y = self.adjustSize(y)
            bottom_ref: bool | str = True if joint.wall_bottom == "e" else joint.wall_bottom
            top_ref: bool | str = lid.top_edge if lid.top_edge != "e" else False
            h = self.adjustSize(h, bottom_ref, top_ref)

        if x <= 2 * t or y <= 2 * t or h <= 2 * t:
            raise ValueError(
                f"Inner dimensions ({x:.2f} x {y:.2f} x {h:.2f} mm) must exceed 2 * thickness ({2 * t:.2f} mm)"
            )

        cols = self.dividers_x + 1
        rows = self.dividers_y + 1
        cell_x = (x - self.dividers_x * t) / cols
        cell_y = (y - self.dividers_y * t) / rows
        if cell_x <= t or cell_y <= t:
            raise ValueError(
                f"Too many dividers for box size: compartment size ({cell_x:.2f} x {cell_y:.2f} mm) "
                f"must exceed thickness ({t:.2f} mm)"
            )

        div_h = h * float(self.divider_height_ratio)
        return _ResolvedGeometry(
            x=x,
            y=y,
            h=h,
            div_h=div_h,
            sx=[cell_x] * cols,
            sy=[cell_y] * rows,
            joint=joint,
            lid=lid,
        )

    def validate_params(self) -> None:
        if getattr(self, "edges", None):
            self._resolve_geometry()
        else:
            self._validate_raw_params()

    def _x_holes(self, sx: list[float], div_h: float) -> None:
        t = self.thickness
        posx = -0.5 * t
        for cx in sx[:-1]:
            posx += cx + t
            self.fingerHolesAt(posx, 0, div_h)

    def _y_holes(self, sy: list[float], div_h: float) -> None:
        t = self.thickness
        posy = -0.5 * t
        for cy in sy[:-1]:
            posy += cy + t
            self.fingerHolesAt(posy, 0, div_h)

    def _x_slots(self, sx: list[float], sy: list[float]) -> None:
        t = self.thickness
        posx = -0.5 * t
        for cx in sx[:-1]:
            posx += cx + t
            posy = 0.0
            for cy in sy:
                self.fingerHolesAt(posx, posy, cy)
                posy += cy + t

    def _y_slots(self, sx: list[float], sy: list[float]) -> None:
        t = self.thickness
        posy = -0.5 * t
        for cy in sy[:-1]:
            posy += cy + t
            posx = 0.0
            for cx in reversed(sx):
                self.fingerHolesAt(posy, posx, cx)
                posx += cx + t

    def render(self) -> None:
        geom = self._resolve_geometry()
        x, y, h, div_h = geom.x, geom.y, geom.h, geom.div_h
        sx, sy = geom.sx, geom.sy
        joint, lid = geom.joint, geom.lid

        tl, tb, tr, tf = self.topEdges(lid.top_edge)
        ignore_widths = list(lid.ignore_widths)
        if lid.top_edge == "i":
            self.edges["i"].settings.style = "flush_inset"

        front_back_cb = [lambda: self._x_holes(sx, div_h)] if joint.use_finger_holes and self.dividers_x > 0 else None
        left_cb = [lambda: self._y_holes(sy, div_h)] if joint.use_finger_holes and self.dividers_y > 0 else None
        right_cb = (
            [self.mirrorX(lambda: self._y_holes(sy, div_h), y)]
            if joint.use_finger_holes and self.dividers_y > 0
            else None
        )
        bottom_cb = (
            [
                (lambda: self._x_slots(sx, sy)) if self.dividers_x > 0 else None,
                (lambda: self._y_slots(sx, sy)) if self.dividers_y > 0 else None,
            ]
            if joint.use_finger_holes and (self.dividers_x > 0 or self.dividers_y > 0)
            else None
        )

        with self.saved_context():
            self.rectangularWall(
                x, y, joint.bottom_edges, callback=bottom_cb, move="up", label="bottom"
            )
            self.rectangularWall(
                x,
                h,
                [joint.wall_bottom, joint.front_back_side, tf, joint.front_back_side],
                callback=front_back_cb,
                ignore_widths=ignore_widths,
                move="up",
                label="front",
            )
            self.rectangularWall(
                x,
                h,
                [joint.wall_bottom, joint.front_back_side, tb, joint.front_back_side],
                callback=front_back_cb,
                ignore_widths=ignore_widths,
                move="mirror up",
                label="back",
            )
            y_slot_depth = 0.5 * div_h if self.dividers_x > 0 else 0
            for j in range(self.dividers_y):
                y_div_edges = [
                    edges.SlottedEdge(self, sx, joint.divider_bottom, slots=y_slot_depth),
                    joint.divider_side,
                    "e",
                    joint.divider_side,
                ]
                self.rectangularWall(x, div_h, y_div_edges, move="up", label=f"divider y {j + 1}")

        col1_w = max(
            x + 2.0 * self.edges[ch].spacing()
            for ch in (joint.front_back_side, joint.bottom_edges[1], joint.divider_side)
        )
        self.move(col1_w, h, "right only", before=True)

        with self.saved_context():
            self.rectangularWall(
                y,
                h,
                [joint.wall_bottom, joint.left_right_side, tl, joint.left_right_side],
                callback=left_cb,
                ignore_widths=ignore_widths,
                move="up",
                label="left",
            )
            self.rectangularWall(
                y,
                h,
                [joint.wall_bottom, joint.left_right_side, tr, joint.left_right_side],
                callback=right_cb,
                ignore_widths=ignore_widths,
                move="up",
                label="right",
            )
            x_slot_depth = 0.5 * div_h if self.dividers_y > 0 else 0
            for i in range(self.dividers_x):
                x_div_edges = [
                    edges.SlottedEdge(self, sy, joint.divider_bottom),
                    joint.divider_side,
                    edges.SlottedEdge(self, sy[::-1], "e", slots=x_slot_depth),
                    joint.divider_side,
                ]
                self.rectangularWall(y, div_h, x_div_edges, move="up", label=f"divider x {i + 1}")

        if not self.add_lid:
            return

        col2_w = max(
            y + 2.0 * self.edges[ch].spacing()
            for ch in (joint.left_right_side, joint.divider_side)
        )
        self.move(col2_w, h, "right only", before=True)

        if lid.uses_draw_lid:
            self.drawLid(x, y, lid.top_edge)
        else:
            self.lidSettings.style = lid.lid_style
            self.lid(x, y, lid.top_edge)
