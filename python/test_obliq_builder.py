"""Unit and end-to-end CLI tests for python/obliq_builder.py."""

from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "python"))

from obliq_builder import (  # noqa: E402
    ComponentBuilder,
    LIBRARY_MANIFEST_FORMAT,
    LibraryCatalog,
    ModelBuilder,
    format_c99_initializer,
    infer_data_type,
)


class TestObliqBuilder(unittest.TestCase):
    def test_c99_formatting_and_type_inference(self) -> None:
        self.assertEqual(format_c99_initializer(9.81), "9.81")
        self.assertEqual(format_c99_initializer(True), "true")
        self.assertEqual(format_c99_initializer([0, 0, 9.81]), "{0, 0, 9.81}")
        self.assertEqual(format_c99_initializer([[1, 0], [0, 1]]), "{{1, 0}, {0, 1}}")
        self.assertEqual(infer_data_type(3.14), "double")
        self.assertEqual(infer_data_type([1.0, 2.0, 3.0]), "double[3]")
        self.assertEqual(infer_data_type([[1.0, 0.0], [0.0, 1.0]]), "double[2][2]")
        self.assertEqual(infer_data_type(False), "bool")

    def test_catalog_validation_and_end_to_end_cli(self) -> None:
        with tempfile.TemporaryDirectory(prefix="obliq_py_test_") as tmp:
            tmp_path = Path(tmp)

            # 1. Build a small component library using ComponentBuilder
            lib_dir = tmp_path / "demo-lib"
            comp_dir = lib_dir / "components"
            comp_dir.mkdir(parents=True)

            comp = ComponentBuilder(
                "gain_vec",
                "Vector Gain",
                description="Scales a 3-vector input by gain_k",
                category="Math",
            )
            u_in = comp.add_input("u_mps", "double[3]", unit="m/s")
            comp.add_input("bias_mps", "double[3]", unit="m/s", default_value=[0.0, 0.0, 0.0])
            y_out = comp.add_output("y_mps", "double[3]", unit="m/s")
            comp.add_parameter("gain_k", 2.0, data_type="double")
            sc = comp.main_sheet.scale("Gain", "gain_k")
            comp.main_sheet.connect(u_in, sc)
            comp.main_sheet.connect(sc, y_out)
            comp.save(comp_dir / "gain_vec.json")

            (lib_dir / "obliq-library.json").write_text(
                json.dumps(
                    {
                        "format": LIBRARY_MANIFEST_FORMAT,
                        "schemaVersion": "1.0",
                        "id": "demo-lib",
                        "name": "Demo Library",
                        "version": "0.1.0",
                        "components": [
                            {"id": "gain_vec", "path": "components/gain_vec.json", "category": "Math"}
                        ],
                    },
                    indent=2,
                ),
                encoding="utf-8",
            )

            # 2. Discover catalog & verify bad port/parameter names fail fast in Python
            catalog = LibraryCatalog.discover(search_roots=[tmp_path])
            spec = catalog.get("demo-lib", "gain_vec")
            self.assertIsNotNone(spec)
            assert spec is not None
            self.assertEqual(spec.input_names, ["u_mps", "bias_mps"])
            self.assertEqual(spec.output_names, ["y_mps"])

            m = ModelBuilder("PyDemo", dt=0.01, duration=0.1, obliq_root=REPO_ROOT)
            s = m.main_sheet
            with self.assertRaises(ValueError):
                s.component("Bad", "demo-lib", "gain_vec", ref="local", params={"no_such_param": 1.0}, catalog=catalog)

            src = s.constant("InputVel_mps", [1.0, 2.0, 3.0])
            expected = s.constant("Expected_mps", [3.0, 6.0, 9.0])
            gv = s.component("VecGain", "demo-lib", "gain_vec", ref="local", params={"gain_k": 3.0}, catalog=catalog)
            chk = s.assert_block("CheckOutput", mode="near", tolerance=1e-9)
            disp = s.signal_display("DisplayVel")

            with self.assertRaises(ValueError):
                s.connect(src, gv, dst_port="nonexistent_port")

            s.connect(src, gv, dst_port="u_mps")
            s.connect(gv, chk, src_port="y_mps", dst_port=0)
            s.connect(expected, chk, dst_port=1)
            s.connect(gv, disp, src_port="y_mps")

            model_file = m.save(tmp_path / "py_demo.json")

            # 3. Validate via obliq:validate --json
            prev_home = os.environ.get("OBLIQ_HOME")
            os.environ["OBLIQ_HOME"] = str(tmp_path / "obliq-home")
            try:
                val = m.validate(model_file, library_paths=[lib_dir])
                self.assertTrue(val["valid"], f"Expected valid model, got: {val}")
                self.assertEqual(val["errorCount"], 0)
                self.assertEqual(val["warningCount"], 0)

                # 4. Run obliq:import --layout --hydrate into isolated OBLIQ_HOME
                imp = m.import_to_app(
                    model_file,
                    out_path=tmp_path / "py_demo_hydrated.json",
                    library_paths=[lib_dir],
                    hydrate=True,
                    layout=True,
                )
                self.assertTrue(imp["ok"])
                self.assertEqual(imp["action"], "created")
                self.assertEqual(imp["hydratedSnapshots"], 1)
                self.assertTrue((tmp_path / "py_demo_hydrated.json").is_file())

                # 5. Run native C Assert test via obliq:test --json
                report = m.run_tests(model_file, library_paths=[lib_dir])
                self.assertEqual(report["exitCode"], 0, f"Test failed: {report}")
                self.assertEqual(report["models"][0]["status"], "passed")

                # 6. Emit standalone C project via obliq:cgen --json
                cgen = m.generate_c(model_file, tmp_path / "cgen_out", library_paths=[lib_dir])
                self.assertTrue(cgen["ok"])
                self.assertIn("cgen-manifest.json", cgen["files"])
            finally:
                if prev_home is None:
                    os.environ.pop("OBLIQ_HOME", None)
                else:
                    os.environ["OBLIQ_HOME"] = prev_home


if __name__ == "__main__":
    unittest.main()
