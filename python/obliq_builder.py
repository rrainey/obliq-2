"""Zero-dependency Python builder for obliq-2 models and component libraries.

Generates valid obliq-2 ModelData (v2.3) and ComponentDocument (v1.0) JSON,
introspects local/peer component libraries for port/parameter validation, and
wraps obliq-2 CLI commands (validate, layout, import, test, cgen).

Example:
    from obliq_builder import ModelBuilder, LibraryCatalog

    catalog = LibraryCatalog.discover()
    m = ModelBuilder("DropTest", dt=0.01, duration=2.0)
    s = m.main_sheet
    f = s.constant("Force_N", [0.0, 0.0, 0.0])
    tau = s.constant("Moment_Nm", [0.0, 0.0, 0.0])
    g = s.constant("Gravity_mps2", [0.0, 0.0, 9.81])
    kin = s.component(
        "Kinematics",
        "obliq-engineering-core",
        "rigid_body_6dof_fixed",
        ref="v0.1.0",
        params={"mass_kg": 1.5},
        catalog=catalog,
    )
    disp = s.signal_display("Position_m")
    s.connect(f, kin, dst_port="force_body_N")
    s.connect(tau, kin, dst_port="moment_body_Nm")
    s.connect(g, kin, dst_port="gravity_ned_mps2")
    s.connect(kin, disp, src_port="pos_ned_m")
    m.save("drop_test.json")
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
from typing import Any, Iterable, Sequence

__all__ = [
    "BlockRef",
    "ComponentBuilder",
    "LibraryCatalog",
    "ModelBuilder",
    "ObliqCliError",
    "SheetBuilder",
    "format_c99_initializer",
    "infer_data_type",
]

LIBRARY_MANIFEST_FORMAT = "obliq-component-library"


class ObliqCliError(RuntimeError):
    """Raised when an obliq-2 CLI invocation returns a non-zero exit status."""

    def __init__(self, command: Sequence[str], returncode: int, stdout: str, stderr: str) -> None:
        self.command = list(command)
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr
        detail = stderr.strip() or stdout.strip() or f"exit status {returncode}"
        super().__init__(f"Command {' '.join(command)} failed ({returncode}): {detail}")


def _to_plain(val: Any) -> Any:
    """Convert NumPy scalars/arrays or tuples into plain Python JSON-serializable values."""
    if hasattr(val, "tolist") and callable(val.tolist):
        val = val.tolist()
    if isinstance(val, tuple):
        return [_to_plain(x) for x in val]
    if isinstance(val, list):
        return [_to_plain(x) for x in val]
    return val


def format_c99_initializer(val: Any) -> str:
    """Format a Python scalar, bool, 1D list, 2D list, or NumPy array as a C99 initializer."""
    val = _to_plain(val)
    if isinstance(val, str):
        return val
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return repr(float(val)) if isinstance(val, float) else str(val)
    if isinstance(val, list):
        return "{" + ", ".join(format_c99_initializer(item) for item in val) + "}"
    raise TypeError(f"Unsupported C99 initializer value: {val!r}")


def infer_data_type(val: Any) -> str:
    """Infer an obliq-2 C-style signal type from a Python value or C99 initializer."""
    val = _to_plain(val)
    if isinstance(val, bool):
        return "bool"
    if isinstance(val, (int, float)):
        return "double"
    if isinstance(val, list):
        if len(val) == 0:
            raise ValueError("Cannot infer obliq data type from an empty list")
        if isinstance(val[0], list):
            rows = len(val)
            cols = len(val[0])
            base = "bool" if (cols > 0 and isinstance(val[0][0], bool)) else "double"
            return f"{base}[{rows}][{cols}]"
        base = "bool" if isinstance(val[0], bool) else "double"
        return f"{base}[{len(val)}]"
    return "double"


def _slugify(name: str, fallback: str) -> str:
    slug = re.sub(r"[^a-z0-9_]+", "_", name.strip().lower()).strip("_")
    return slug or fallback


def _default_obliq_root() -> Path:
    env_root = os.environ.get("OBLIQ_ROOT")
    if env_root:
        return Path(env_root).resolve()
    # python/obliq_builder.py -> repo root is parent of python/
    return Path(__file__).resolve().parent.parent


@dataclass
class ComponentSpec:
    """Metadata loaded from a local component library JSON file."""

    library_id: str
    component_id: str
    name: str
    file_path: Path
    block_type: str
    input_port_specs: list[dict[str, Any]]
    output_port_specs: list[dict[str, Any]]
    parameters: list[dict[str, Any]]

    @property
    def input_names(self) -> list[str]:
        return [p["name"] for p in self.input_port_specs]

    @property
    def output_names(self) -> list[str]:
        return [p["name"] for p in self.output_port_specs]

    @property
    def parameter_map(self) -> dict[str, dict[str, Any]]:
        return {p["name"]: p for p in self.parameters if "name" in p}


class LibraryCatalog:
    """Discovers and inspects local/peer obliq-2 component libraries in pure Python."""

    def __init__(self) -> None:
        self._libraries: dict[str, Path] = {}
        self._components: dict[tuple[str, str], ComponentSpec] = {}

    def add_library_dir(self, directory: str | Path) -> str | None:
        root = Path(directory).resolve()
        manifest_path = root / "obliq-library.json"
        components_dir = root / "components"
        if not manifest_path.is_file() or not components_dir.is_dir():
            return None
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            return None
        if not isinstance(manifest, dict):
            return None
        fmt = manifest.get("format")
        if fmt is not None and fmt != LIBRARY_MANIFEST_FORMAT:
            return None
        if fmt is None and manifest.get("schemaVersion") != "1.0":
            return None
        lib_id = manifest.get("id")
        if not isinstance(lib_id, str) or not lib_id:
            return None
        self._libraries[lib_id] = root
        for entry in manifest.get("components") or []:
            rel = entry.get("path") or entry.get("file") if isinstance(entry, dict) else None
            if not isinstance(entry, dict) or not entry.get("id") or not rel:
                continue
            comp_file = root / rel
            if not comp_file.is_file():
                continue
            try:
                doc = json.loads(comp_file.read_text(encoding="utf-8"))
            except Exception:
                continue
            spec = ComponentSpec(
                library_id=lib_id,
                component_id=entry["id"],
                name=doc.get("name", entry.get("name", entry["id"])),
                file_path=comp_file,
                block_type=doc.get("blockType", "subsystem"),
                input_port_specs=list(doc.get("inputPortSpecs") or []),
                output_port_specs=list(doc.get("outputPortSpecs") or []),
                parameters=list(doc.get("parameters") or []),
            )
            self._components[(lib_id, spec.component_id)] = spec
        return lib_id

    @classmethod
    def discover(
        cls,
        search_roots: Sequence[str | Path] | None = None,
        extra_library_dirs: Sequence[str | Path] | None = None,
    ) -> "LibraryCatalog":
        """Scan bundled CWD libraries, sibling directories of obliq-2 / cwd, and OBLIQ_LIBRARY_PATH."""
        catalog = cls()
        roots: list[Path] = []
        if search_roots:
            roots.extend(Path(r).resolve() for r in search_roots)
        else:
            obliq_root = _default_obliq_root()
            cwd = Path.cwd().resolve()
            for bundled_parent in (cwd, obliq_root):
                bundled = bundled_parent / "obliq-engineering-core"
                if bundled.is_dir():
                    catalog.add_library_dir(bundled)
            obliq_parent = obliq_root.parent
            cwd_parent = cwd.parent
            for p in (obliq_parent, cwd_parent):
                if p not in roots:
                    roots.append(p)
        env_paths = os.environ.get("OBLIQ_LIBRARY_PATH", "")
        for p in env_paths.split(os.pathsep):
            p = p.strip()
            if p:
                candidate = Path(p).resolve()
                if (candidate / "obliq-library.json").is_file():
                    catalog.add_library_dir(candidate)
                elif candidate.is_dir():
                    roots.append(candidate)
        for d in extra_library_dirs or []:
            catalog.add_library_dir(d)
        for root in roots:
            if not root.is_dir():
                continue
            try:
                children = sorted(root.iterdir())
            except OSError:
                continue
            for child in children:
                if child.name.startswith(".") or child.name == "node_modules" or not child.is_dir():
                    continue
                catalog.add_library_dir(child)
        return catalog

    @property
    def library_paths(self) -> list[Path]:
        return list(self._libraries.values())

    def get(self, library_id: str, component_id: str) -> ComponentSpec | None:
        return self._components.get((library_id, component_id))

    def list_components(self, library_id: str | None = None) -> list[ComponentSpec]:
        return [
            spec
            for (lid, _), spec in sorted(self._components.items())
            if library_id is None or lid == library_id
        ]


@dataclass
class BlockRef:
    """Handle to a block created on a SheetBuilder."""

    id: str
    name: str
    type: str
    input_ports: list[str] = field(default_factory=list)
    output_ports: list[str] = field(default_factory=list)


class SheetBuilder:
    """Fluent builder for a single obliq-2 sheet (blocks + connections)."""

    def __init__(
        self,
        sheet_id: str = "main",
        name: str = "Main",
        extents: tuple[int, int] = (1000, 800),
    ) -> None:
        self.id = sheet_id
        self.name = name
        self.extents = {"width": extents[0], "height": extents[1]}
        self._blocks: list[dict[str, Any]] = []
        self._connections: list[dict[str, Any]] = []
        self._block_refs: dict[str, BlockRef] = {}
        self._used_ids: set[str] = set()
        self._wire_counter = 0

    def _alloc_id(self, name: str, explicit_id: str | None = None) -> str:
        if explicit_id:
            if explicit_id in self._used_ids:
                raise ValueError(f"Duplicate block id '{explicit_id}' on sheet '{self.name}'")
            self._used_ids.add(explicit_id)
            return explicit_id
        base = _slugify(name, f"blk_{len(self._blocks) + 1}")
        candidate = base
        n = 2
        while candidate in self._used_ids:
            candidate = f"{base}_{n}"
            n += 1
        self._used_ids.add(candidate)
        return candidate

    def block(
        self,
        block_type: str,
        name: str,
        parameters: dict[str, Any] | None = None,
        *,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
        inputs: list[str] | None = None,
        outputs: list[str] | None = None,
    ) -> BlockRef:
        bid = self._alloc_id(name, block_id)
        entry: dict[str, Any] = {
            "id": bid,
            "type": block_type,
            "name": name,
            "position": {"x": position[0], "y": position[1]},
            "parameters": dict(parameters or {}),
        }
        if inputs is not None:
            entry["inputs"] = list(inputs)
        if outputs is not None:
            entry["outputs"] = list(outputs)
        self._blocks.append(entry)
        ref = BlockRef(
            id=bid,
            name=name,
            type=block_type,
            input_ports=list(inputs or []),
            output_ports=list(outputs or []),
        )
        self._block_refs[bid] = ref
        return ref

    # --- Typed block helpers -------------------------------------------------

    def constant(
        self,
        name: str,
        value: Any,
        *,
        data_type: str | None = None,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        plain = _to_plain(value)
        dtype = data_type or infer_data_type(plain)
        return self.block(
            "source",
            name,
            {"signalType": "constant", "dataType": dtype, "value": plain},
            block_id=block_id,
            position=position,
        )

    def parameter_source(
        self,
        name: str,
        parameter_name: str,
        *,
        data_type: str = "double",
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block(
            "source",
            name,
            {
                "signalType": "constant",
                "dataType": data_type,
                "useParameter": True,
                "parameterName": parameter_name,
            },
            block_id=block_id,
            position=position,
        )

    def source(
        self,
        name: str,
        signal_type: str = "constant",
        *,
        data_type: str = "double",
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
        **params: Any,
    ) -> BlockRef:
        p = {"signalType": signal_type, "dataType": data_type, **{k: _to_plain(v) for k, v in params.items()}}
        return self.block("source", name, p, block_id=block_id, position=position)

    def clock(self, name: str = "Clock", *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("clock", name, {}, block_id=block_id, position=position)

    def input_port(
        self,
        name: str,
        *,
        data_type: str = "double",
        port_name: str | None = None,
        default_value: Any = None,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        params: dict[str, Any] = {"portName": port_name or name, "dataType": data_type}
        if default_value is not None:
            params["defaultValue"] = format_c99_initializer(default_value)
        return self.block("input_port", name, params, block_id=block_id, position=position)

    def output_port(
        self,
        name: str,
        *,
        port_name: str | None = None,
        data_type: str | None = None,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        params: dict[str, Any] = {"portName": port_name or name}
        if data_type is not None:
            params["dataType"] = data_type
        return self.block("output_port", name, params, block_id=block_id, position=position)

    def scale(
        self,
        name: str,
        gain: float | str,
        *,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block("scale", name, {"gain": gain}, block_id=block_id, position=position)

    def sum(
        self,
        name: str,
        signs: str = "++",
        *,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block("sum", name, {"signs": signs, "numInputs": len(signs)}, block_id=block_id, position=position)

    def multiply(
        self,
        name: str,
        num_inputs: int = 2,
        *,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block("multiply", name, {"numInputs": num_inputs}, block_id=block_id, position=position)

    def divide(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("divide", name, {}, block_id=block_id, position=position)

    def matrix_multiply(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("matrix_multiply", name, {}, block_id=block_id, position=position)

    def cross(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("cross", name, {}, block_id=block_id, position=position)

    def dot(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("dot", name, {}, block_id=block_id, position=position)

    def mag(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("mag", name, {}, block_id=block_id, position=position)

    def transpose(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("transpose", name, {}, block_id=block_id, position=position)

    def evaluate(
        self,
        name: str,
        expression: str,
        *,
        num_inputs: int = 1,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block(
            "evaluate",
            name,
            {"numInputs": num_inputs, "expression": expression},
            block_id=block_id,
            position=position,
        )

    def integrator(
        self,
        name: str,
        *,
        initial_value: Any = 0.0,
        show_init_port: bool = False,
        show_reset_input: bool = False,
        show_enable_input: bool = False,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        params: dict[str, Any] = {
            "initialValue": _to_plain(initial_value),
            "showInitPort": show_init_port,
            "showResetInput": show_reset_input,
            "showEnableInput": show_enable_input,
        }
        return self.block("integrator", name, params, block_id=block_id, position=position)

    def unit_delay(
        self,
        name: str,
        *,
        initial_value: Any = 0.0,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block("unit_delay", name, {"initialValue": _to_plain(initial_value)}, block_id=block_id, position=position)

    def mux(
        self,
        name: str,
        rows: int,
        cols: int = 1,
        *,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block("mux", name, {"rows": rows, "cols": cols}, block_id=block_id, position=position)

    def demux(
        self,
        name: str,
        output_count: int,
        *,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block("demux", name, {"outputCount": output_count}, block_id=block_id, position=position)

    def orientation_conversion(
        self,
        name: str,
        conversion_type: str,
        *,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        valid = {"euler_to_dcm", "dcm_to_euler", "euler_to_quat", "quat_to_euler", "quat_to_dcm", "dcm_to_quat"}
        if conversion_type not in valid:
            raise ValueError(f"Unknown orientation_conversion type '{conversion_type}'; expected one of {sorted(valid)}")
        return self.block("orientation_conversion", name, {"conversionType": conversion_type}, block_id=block_id, position=position)

    def body2quaternion_rates(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("body2quaternion_rates", name, {}, block_id=block_id, position=position)

    def trig(
        self,
        name: str,
        function: str = "sin",
        *,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block("trig", name, {"function": function}, block_id=block_id, position=position)

    def limit(
        self,
        name: str,
        lower_limit: float | str,
        upper_limit: float | str,
        *,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        return self.block("limit", name, {"lowerLimit": lower_limit, "upperLimit": upper_limit}, block_id=block_id, position=position)

    def sheet_label_sink(self, name: str, signal_name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("sheet_label_sink", name, {"signalName": signal_name}, block_id=block_id, position=position)

    def sheet_label_source(self, name: str, signal_name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("sheet_label_source", name, {"signalName": signal_name}, block_id=block_id, position=position)

    def signal_display(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("signal_display", name, {}, block_id=block_id, position=position)

    def signal_logger(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("signal_logger", name, {}, block_id=block_id, position=position)

    def no_connection(self, name: str, *, block_id: str | None = None, position: tuple[float, float] = (0.0, 0.0)) -> BlockRef:
        return self.block("no_connection", name, {}, block_id=block_id, position=position)

    def assert_block(
        self,
        name: str,
        *,
        mode: str = "near",
        tolerance: float = 1e-6,
        relative_tolerance: float = 0.0,
        lower_bound: float | None = None,
        upper_bound: float | None = None,
        after_time: float | None = None,
        before_time: float | None = None,
        stop_on_failure: bool = False,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        params: dict[str, Any] = {
            "mode": mode,
            "tolerance": tolerance,
            "relativeTolerance": relative_tolerance,
            "stopOnFailure": stop_on_failure,
        }
        if lower_bound is not None:
            params["lowerBound"] = lower_bound
        if upper_bound is not None:
            params["upperBound"] = upper_bound
        if after_time is not None:
            params["afterTime"] = after_time
        if before_time is not None:
            params["beforeTime"] = before_time
        return self.block("assert", name, params, block_id=block_id, position=position)

    def subsystem(
        self,
        name: str,
        *,
        code_gen_strategy: str = "flatten",
        parameters: Sequence[dict[str, Any]] | None = None,
        input_ports: list[str] | None = None,
        output_ports: list[str] | None = None,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> tuple[BlockRef, "SheetBuilder"]:
        inner = SheetBuilder(sheet_id=f"{_slugify(name, 'sub')}_main", name="Main")
        params: dict[str, Any] = {
            "codeGenStrategy": code_gen_strategy,
            "sheets": [inner],  # serialized lazily in to_dict()
            "parameters": list(parameters or []),
            "showPortNames": True,
        }
        if input_ports is not None:
            params["inputPorts"] = list(input_ports)
        if output_ports is not None:
            params["outputPorts"] = list(output_ports)
        ref = self.block(
            "subsystem",
            name,
            params,
            block_id=block_id,
            position=position,
            inputs=input_ports,
            outputs=output_ports,
        )
        return ref, inner

    def component(
        self,
        name: str,
        library_id: str,
        component_id: str,
        *,
        ref: str = "v0.1.0",
        commit: str | None = None,
        params: dict[str, Any] | None = None,
        catalog: LibraryCatalog | None = None,
        block_id: str | None = None,
        position: tuple[float, float] = (0.0, 0.0),
    ) -> BlockRef:
        """Place a reusable component from a component library.

        When `catalog` is provided and contains the component, port names and
        parameter override names are validated immediately in Python.
        """
        spec = catalog.get(library_id, component_id) if catalog else None
        param_entries: list[dict[str, Any]] = []
        if params:
            spec_params = spec.parameter_map if spec else {}
            for pname, pval in params.items():
                if spec and pname not in spec_params:
                    valid_names = sorted(spec_params.keys())
                    raise ValueError(
                        f"Component '{library_id}/{component_id}' has no parameter '{pname}'. "
                        f"Available: {valid_names}"
                    )
                sp = spec_params.get(pname)
                dtype = sp.get("dataType") or sp.get("signalType") if sp else infer_data_type(pval)
                param_entries.append(
                    {
                        "name": pname,
                        "dataType": dtype,
                        "defaultValue": format_c99_initializer(pval),
                    }
                )

        ext_ref: dict[str, Any] = {
            "kind": "library",
            "libraryId": library_id,
            "componentId": component_id,
            "ref": ref,
        }
        if commit:
            ext_ref["commit"] = commit

        block_params: dict[str, Any] = {
            "codeGenStrategy": "segregated",
            "externalRef": ext_ref,
            "parameters": param_entries,
            "showPortNames": True,
        }
        in_names: list[str] | None = None
        out_names: list[str] | None = None
        block_type = "subsystem"
        if spec:
            block_type = spec.block_type
            in_names = spec.input_names
            out_names = spec.output_names
            block_params["inputPorts"] = in_names
            block_params["outputPorts"] = out_names
            block_params["inputPortSpecs"] = spec.input_port_specs
            block_params["outputPortSpecs"] = spec.output_port_specs

        return self.block(
            block_type,
            name,
            block_params,
            block_id=block_id,
            position=position,
            inputs=in_names,
            outputs=out_names,
        )

    # --- Wiring --------------------------------------------------------------

    def connect(
        self,
        source: BlockRef | str,
        target: BlockRef | str,
        *,
        src_port: int | str = 0,
        dst_port: int | str = 0,
        wire_id: str | None = None,
    ) -> str:
        """Connect source -> target using integer port indices or port names."""
        src_ref = source if isinstance(source, BlockRef) else self._block_refs.get(source)
        tgt_ref = target if isinstance(target, BlockRef) else self._block_refs.get(target)
        src_id = src_ref.id if src_ref else str(source)
        tgt_id = tgt_ref.id if tgt_ref else str(target)

        self._wire_counter += 1
        wid = wire_id or f"w_{self._wire_counter}"
        conn: dict[str, Any] = {
            "id": wid,
            "sourceBlockId": src_id,
            "targetBlockId": tgt_id,
        }

        if isinstance(src_port, str):
            if src_ref and src_ref.output_ports and src_port not in src_ref.output_ports:
                raise ValueError(
                    f"Block '{src_ref.name}' has no output port '{src_port}'. Available: {src_ref.output_ports}"
                )
            conn["sourcePortName"] = src_port
            if src_ref and src_port in src_ref.output_ports:
                conn["sourcePortIndex"] = src_ref.output_ports.index(src_port)
        else:
            conn["sourcePortIndex"] = int(src_port)

        if isinstance(dst_port, str):
            if dst_port not in ("_enable", "enable") and tgt_ref and tgt_ref.input_ports and dst_port not in tgt_ref.input_ports:
                raise ValueError(
                    f"Block '{tgt_ref.name}' has no input port '{dst_port}'. Available: {tgt_ref.input_ports}"
                )
            conn["targetPortName"] = dst_port
            if tgt_ref and dst_port in tgt_ref.input_ports:
                conn["targetPortIndex"] = tgt_ref.input_ports.index(dst_port)
        else:
            conn["targetPortIndex"] = int(dst_port)

        self._connections.append(conn)
        return wid

    def to_dict(self) -> dict[str, Any]:
        blocks_out: list[dict[str, Any]] = []
        for b in self._blocks:
            bcopy = dict(b)
            params = dict(b.get("parameters") or {})
            if isinstance(params.get("sheets"), list):
                serialized_sheets = [
                    s.to_dict() if isinstance(s, SheetBuilder) else s
                    for s in params["sheets"]
                ]
                params["sheets"] = serialized_sheets
                # Auto-derive inputPorts / outputPorts from inner input_port / output_port blocks if not explicit
                if "inputPorts" not in params:
                    in_names = [
                        ib.get("parameters", {}).get("portName") or ib["name"]
                        for sh in serialized_sheets
                        for ib in sh.get("blocks", [])
                        if ib.get("type") == "input_port"
                    ]
                    if in_names:
                        params["inputPorts"] = in_names
                        bcopy["inputs"] = in_names
                if "outputPorts" not in params:
                    out_names = [
                        ob.get("parameters", {}).get("portName") or ob["name"]
                        for sh in serialized_sheets
                        for ob in sh.get("blocks", [])
                        if ob.get("type") == "output_port"
                    ]
                    if out_names:
                        params["outputPorts"] = out_names
                        bcopy["outputs"] = out_names
            bcopy["parameters"] = params
            blocks_out.append(bcopy)

        return {
            "id": self.id,
            "name": self.name,
            "blocks": blocks_out,
            "connections": list(self._connections),
            "extents": dict(self.extents),
        }


class ModelBuilder:
    """High-level Python builder for complete obliq-2 ModelData (v2.3) files."""

    def __init__(
        self,
        name: str,
        *,
        description: str = "",
        dt: float = 0.01,
        duration: float = 10.0,
        algorithm: str = "rk4",
        debug_math: bool = False,
        obliq_root: str | Path | None = None,
    ) -> None:
        self.name = name
        self.description = description
        self.dt = dt
        self.duration = duration
        self.algorithm = algorithm
        self.debug_math = debug_math
        self.obliq_root = Path(obliq_root).resolve() if obliq_root else _default_obliq_root()
        self._sheets: list[SheetBuilder] = [SheetBuilder("main", "Main")]
        self._parameters: list[dict[str, Any]] = []
        self._data_stores: list[dict[str, Any]] = []
        self._libraries: list[dict[str, Any]] = []

    @property
    def main_sheet(self) -> SheetBuilder:
        return self._sheets[0]

    def add_sheet(self, name: str, sheet_id: str | None = None) -> SheetBuilder:
        sid = sheet_id or _slugify(name, f"sheet_{len(self._sheets) + 1}")
        s = SheetBuilder(sid, name)
        self._sheets.append(s)
        return s

    def add_parameter(self, name: str, value: Any, *, data_type: str | None = None) -> None:
        plain = _to_plain(value)
        dtype = data_type or infer_data_type(plain)
        self._parameters.append(
            {
                "name": name,
                "dataType": dtype,
                "defaultValue": format_c99_initializer(plain),
                "signalType": dtype,
                "value": plain,
            }
        )

    def add_data_store(self, name: str, *, data_type: str = "double", initial_value: Any = 0.0) -> None:
        self._data_stores.append(
            {
                "name": name,
                "dataType": data_type,
                "initialValue": format_c99_initializer(initial_value),
            }
        )

    def add_library(self, library_id: str, *, repo_url: str | None = None, description: str | None = None) -> None:
        if any(l["id"] == library_id for l in self._libraries):
            return
        entry: dict[str, Any] = {"id": library_id}
        if repo_url:
            entry["repoUrl"] = repo_url
        if description:
            entry["description"] = description
        self._libraries.append(entry)

    def to_dict(self, *, wrapped: bool = False) -> dict[str, Any]:
        # Auto-collect referenced library IDs from component blocks
        libs = list(self._libraries)
        seen_libs = {l["id"] for l in libs}
        sheets_data = [s.to_dict() for s in self._sheets]

        def collect_libs(sheets: Iterable[dict[str, Any]]) -> None:
            for sh in sheets:
                for b in sh.get("blocks", []):
                    ext = (b.get("parameters") or {}).get("externalRef")
                    if isinstance(ext, dict) and ext.get("kind") == "library":
                        lid = ext.get("libraryId")
                        if lid and lid not in seen_libs:
                            seen_libs.add(lid)
                            libs.append({"id": lid})
                    inner = (b.get("parameters") or {}).get("sheets")
                    if isinstance(inner, list):
                        collect_libs(inner)

        collect_libs(sheets_data)

        data: dict[str, Any] = {
            "version": "2.3",
            "metadata": {
                "created": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                "description": self.description or self.name,
            },
            "sheets": sheets_data,
            "globalSettings": {
                "simulationTimeStep": self.dt,
                "simulationDuration": self.duration,
                "integrationAlgorithm": self.algorithm,
                "debugMath": self.debug_math,
            },
            "parameters": list(self._parameters),
            "dataStores": list(self._data_stores),
        }
        if libs:
            data["libraries"] = libs
        return {"name": self.name, "data": data} if wrapped else data

    def save(self, path: str | Path, *, wrapped: bool = False) -> Path:
        dest = Path(path).resolve()
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(json.dumps(self.to_dict(wrapped=wrapped), indent=2) + "\n", encoding="utf-8")
        return dest

    # --- CLI wrappers --------------------------------------------------------

    def _run_cli(self, script_name: str, args: Sequence[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
        cmd = ["npx", "tsx", str(self.obliq_root / "scripts" / script_name), *args]
        proc = subprocess.run(cmd, cwd=str(self.obliq_root), capture_output=True, text=True)
        if check and proc.returncode != 0:
            raise ObliqCliError(cmd, proc.returncode, proc.stdout, proc.stderr)
        return proc

    def _parse_json_stdout(self, proc: subprocess.CompletedProcess[str], script_name: str) -> dict[str, Any]:
        text = proc.stdout.strip()
        if not text:
            raise ObliqCliError([script_name], proc.returncode, proc.stdout, proc.stderr)
        # Some obliq codegen paths log informational lines before the final JSON payload.
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            idx = text.rfind("\n{")
            if idx >= 0:
                return json.loads(text[idx + 1 :])
            raise ObliqCliError([script_name], proc.returncode, proc.stdout, proc.stderr)

    def validate(
        self,
        model_path: str | Path,
        *,
        library_paths: Sequence[str | Path] = (),
        strict_clean: bool = False,
    ) -> dict[str, Any]:
        args = [str(Path(model_path).resolve()), "--json"]
        for lp in library_paths:
            args.extend(["--library-path", str(Path(lp).resolve())])
        if strict_clean:
            args.append("--strict-clean")
        proc = self._run_cli("obliq-validate.ts", args, check=False)
        return self._parse_json_stdout(proc, "obliq-validate.ts")

    def layout(
        self,
        model_path: str | Path,
        *,
        in_place: bool = True,
        out_path: str | Path | None = None,
        tidy_labels: bool = False,
    ) -> dict[str, Any]:
        args = [str(Path(model_path).resolve()), "--json"]
        if out_path is not None:
            args.extend(["-o", str(Path(out_path).resolve())])
        elif in_place:
            args.append("--in-place")
        if tidy_labels:
            args.append("--tidy-labels")
        proc = self._run_cli("obliq-layout.ts", args)
        return self._parse_json_stdout(proc, "obliq-layout.ts")

    def import_to_app(
        self,
        model_path: str | Path,
        *,
        name: str | None = None,
        model_id: str | None = None,
        upsert: bool = True,
        hydrate: bool = True,
        layout: bool = True,
        link: bool = False,
        out_path: str | Path | None = None,
        no_store: bool = False,
        library_paths: Sequence[str | Path] = (),
    ) -> dict[str, Any]:
        args = [str(Path(model_path).resolve()), "--json"]
        if name or self.name:
            args.extend(["--name", name or self.name])
        if model_id:
            args.extend(["--id", model_id])
        if upsert:
            args.append("--upsert")
        args.append("--hydrate" if hydrate else "--no-hydrate")
        if layout:
            args.append("--layout")
        if link:
            args.append("--link")
        if out_path is not None:
            args.extend(["--out", str(Path(out_path).resolve())])
        if no_store:
            args.append("--no-store")
        for lp in library_paths:
            args.extend(["--library-path", str(Path(lp).resolve())])
        proc = self._run_cli("obliq-import.ts", args)
        return self._parse_json_stdout(proc, "obliq-import.ts")

    def run_tests(
        self,
        model_path: str | Path,
        *,
        library_paths: Sequence[str | Path] = (),
        strict_clean: bool = False,
    ) -> dict[str, Any]:
        args = [str(Path(model_path).resolve()), "--json"]
        for lp in library_paths:
            args.extend(["--library-path", str(Path(lp).resolve())])
        if strict_clean:
            args.append("--strict-clean")
        proc = self._run_cli("obliq-test.ts", args, check=False)
        return self._parse_json_stdout(proc, "obliq-test.ts")

    def generate_c(
        self,
        model_path: str | Path,
        out_dir: str | Path,
        *,
        compile_smoke: bool = False,
        library_paths: Sequence[str | Path] = (),
        strict_clean: bool = False,
    ) -> dict[str, Any]:
        args = [str(Path(model_path).resolve()), "--out", str(Path(out_dir).resolve()), "--json"]
        if compile_smoke:
            args.append("--compile")
        for lp in library_paths:
            args.extend(["--library-path", str(Path(lp).resolve())])
        if strict_clean:
            args.append("--strict-clean")
        proc = self._run_cli("obliq-cgen.ts", args)
        return self._parse_json_stdout(proc, "obliq-cgen.ts")


class ComponentBuilder:
    """Builder for reusable component documents (components/<id>.json)."""

    def __init__(
        self,
        component_id: str,
        name: str,
        *,
        version: str = "0.1.0",
        description: str = "",
        category: str = "General",
        block_type: str = "subsystem",
        subsystem_function: str | None = None,
    ) -> None:
        self.id = component_id
        self.name = name
        self.version = version
        self.description = description
        self.category = category
        self.block_type = block_type
        self.subsystem_function = subsystem_function
        self.main_sheet = SheetBuilder("main", "Main")
        self._input_specs: list[dict[str, Any]] = []
        self._output_specs: list[dict[str, Any]] = []
        self._parameters: list[dict[str, Any]] = []
        self._data_stores: list[dict[str, Any]] = []
        self._tests: list[dict[str, Any]] = []

    def add_input(
        self,
        name: str,
        data_type: str = "double",
        *,
        unit: str | None = None,
        description: str | None = None,
        default_value: Any = None,
    ) -> BlockRef:
        spec: dict[str, Any] = {"name": name, "dataType": data_type}
        if unit:
            spec["unit"] = unit
        if description:
            spec["description"] = description
        if default_value is not None:
            spec["defaultValue"] = format_c99_initializer(default_value)
        self._input_specs.append(spec)
        return self.main_sheet.input_port(name, data_type=data_type, port_name=name, default_value=default_value)

    def add_output(
        self,
        name: str,
        data_type: str = "double",
        *,
        unit: str | None = None,
        description: str | None = None,
    ) -> BlockRef:
        spec: dict[str, Any] = {"name": name, "dataType": data_type}
        if unit:
            spec["unit"] = unit
        if description:
            spec["description"] = description
        self._output_specs.append(spec)
        return self.main_sheet.output_port(name, port_name=name, data_type=data_type)

    def add_parameter(self, name: str, default_value: Any, *, data_type: str | None = None) -> None:
        plain = _to_plain(default_value)
        dtype = data_type or infer_data_type(plain)
        self._parameters.append(
            {
                "name": name,
                "dataType": dtype,
                "defaultValue": format_c99_initializer(plain),
            }
        )

    def add_test(self, test_id: str, name: str, path: str) -> None:
        self._tests.append({"id": test_id, "name": name, "path": path})

    def to_dict(self) -> dict[str, Any]:
        doc: dict[str, Any] = {
            "schemaVersion": "1.0",
            "id": self.id,
            "name": self.name,
            "version": self.version,
            "description": self.description,
            "category": self.category,
            "blockType": self.block_type,
            "inputPortSpecs": list(self._input_specs),
            "outputPortSpecs": list(self._output_specs),
            "parameters": list(self._parameters),
            "dataStores": list(self._data_stores),
            "sheets": [self.main_sheet.to_dict()],
            "tests": list(self._tests),
        }
        if self.subsystem_function:
            doc["subsystemFunction"] = self.subsystem_function
        return doc

    def save(self, path: str | Path) -> Path:
        dest = Path(path).resolve()
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(json.dumps(self.to_dict(), indent=2) + "\n", encoding="utf-8")
        return dest
