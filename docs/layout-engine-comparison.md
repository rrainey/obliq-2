# Layout Engine Comparison and ELK Configuration

This document records the benchmark comparison between the Classic layout engine (`src/lib/layout/autoLayout.ts`) and the ELK Layered engine (`src/lib/layout/elkLayout.ts`), the rationale for `DEFAULT_ELK_OPTIONS`, the subsystem-function scoring rules, and deferred layout work.

For user-facing options and command-line flags, see [Diagram Layout](../README.md#diagram-layout).

## 1. Current Results (3.8.1 Baseline)

The shipped models use `SHIPPED_LAYOUT_OPTIONS` in `scripts/build-fpv-reference-model.ts` (ELK Layered, subsystem functions, mirrored return row, `outputPorts: 'auto'`, Resize Subsystems with 40 px maximum port spacing, subsystem port labels shown, non-subsystem block names hidden, Tidy signal labels off).

### FPV Vehicle (28 sheets, Telemetry sheet removed in 3.8.1)

| Metric | Classic (stored 3.8.0 file) | ELK 3.8.0 (29 sheets) | ELK 3.8.1 (28 sheets) |
|---|---:|---:|---:|
| Wires through blocks (`Thru`) | 557 | 0 | 0 |
| Parallel wire overlaps (`Ovlp`) | 320 | 0 | 0 |
| Block overlaps (`BlkOvl`) | 0 | 0 | 0 |
| Diagonal segments (`Diag`) | 0 | 0 | 0 |
| Wrong port direction (`PortDir`) | 197 | 0 | 0 |
| Small steps (`Jogs`) | 136 | 0 | 0 |
| Crossings (`Cross`) | 5,026 | 3,544 | 3,257 |
| Bends (`Bends`) | — | 3,570 | 3,566 |
| Straight wires (`Strt`) | — | 561 | 582 |
| Total wire length (px) | — | 1,598,409 | 1,527,291 |
| Total sheet area (Mpx) | — | 139.5 | 133.4 |
| `Main` sheet size (px) | — | 2562 × 2514 | 2627 × 2088 |
| `Main` crossings / bends | — | 84 / 300 | 84 / 182 |
| Full-vehicle run time | — | ~3.2 s | ~5.8 s (`column`: 3.3 s) |

All hard metrics (`Thru`, `Ovlp`, `BlkOvl`, `Diag`, `PortDir`, `Jogs`) are `0` on every sheet of all three shipped reference models and all files in `test-models/fpv/`. `__tests__/layout-metrics.test.ts` guards these metrics against `__tests__/layout-metrics.golden.json`.

### Output Ports Rule (`outputPorts: 'auto'`)

With `auto`, `computeElkLayout()` evaluates each sheet that has Output Ports with both `column` (Output Ports in the last layer) and `beside` (single-wire Output Ports placed as satellites beside their driving port). It keeps `beside` only when all hard metrics stay `0` and crossings decrease. On FPV Vehicle, 7 of 28 sheets choose `beside` (`Main`: 161 → 84 crossings, `FlightController`: 616 → 453, `GpsRescue`: 1530 → 1432, `PosHold`: 99 → 94, `Frame`: 37 → 28, `GNSS`: 133 → 116, `Battery`: 1 → 0).

## 2. Chosen ELK Options (`DEFAULT_ELK_OPTIONS`)

Defined in `src/lib/layout/elkLayout.ts`:

| Option | Value | Rationale |
|---|---|---|
| `elk.algorithm` | `layered` | Layered left-to-right signal flow |
| `elk.direction` | `RIGHT` | Left-to-right data flow |
| `elk.edgeRouting` | `ORTHOGONAL` | Orthogonal wires with shared-net routing |
| `elk.layered.layering.strategy` | `NETWORK_SIMPLEX` | Compact layers |
| `elk.layered.nodePlacement.strategy` | `BRANDES_KOEPF` | ~1,000 fewer bends than `NETWORK_SIMPLEX` with zero overlaps |
| `elk.layered.feedbackEdges` | `true` | Consistent feedback edge handling |
| `elk.layered.cycleBreaking.strategy` | `MODEL_ORDER` | Reverses the same feedback edges as `signalFlowOrder()` (−29% crossings vs. list order / `GREEDY_MODEL_ORDER`) |
| `elk.layered.crossingMinimization.greedySwitch.activationThreshold` | `0` | Keeps greedy switch active above ELK's 40-node default cutoff |
| `elk.layered.thoroughness` | `30` | −2.6% crossings vs. default 7; `100` saves 1.4% more at 2.7× time (too slow on browser main thread) |
| `elk.layered.compaction.postCompaction.strategy` | `EDGE_LENGTH` | −8% sheet area and shorter wires; if a sheet gets an overlap, `computeElkLayout()` retries without it |
| Adapter `order` | `'flow'` | Signal-flow order from `signalFlowOrder()` |
| Adapter `outputPorts` | `'auto'` | `beside` when crossings drop with zero hard faults, else `column` |
| Port constraints | `FIXED_POS` | Exact match with `blockGeometry.ts` port offsets |
| Input / Output Ports | `layerConstraint: FIRST / LAST` | Keeps top-level ports at edges (unless Output Port placed `beside`) |

Rejected alternatives:
- `elk.layered.thoroughness=100`: 5.3 s total (1.8 s on `GpsRescue`) on the browser main thread for 1.4% fewer crossings.
- `elk.spacing.nodeNode=10`: too little vertical gap for block names above blocks; default `20` stays.
- `elk.layered.cycleBreaking.strategy=DEPTH_FIRST`: +27% sheet area (185 Mpx) and wide sheets (`GpsRescue` 14,456 px).

## 3. Subsystem Function Scoring (`src/lib/layout/subsystemRole.ts`)

When a subsystem's `subsystemFunction` parameter is unset, `subsystemRole.ts` scores six roles (`controller`, `actuator`, `plant`, `sensor`, `compensator`, `other`). Confidence is `1 − exp(−(best − second))`. The layout uses a suggestion when confidence ≥ 0.6; a user-set value always wins.

| Rule | Role | Weight | Condition |
|---|---|---:|---|
| Name keyword | matching role | 3 (1.5 non-head) | Keyword in name (head noun = last word ≥ 3 letters) |
| Continuous states | `plant` | 1.5 | Contains an integrator or transfer function |
| Three+ continuous states | `plant` | 1.5 | Three or more continuous states |
| One lag | `actuator` | 0.5 | Exactly one continuous state |
| Rigid-body / environment | `plant` | 1.0 | `body2quaternion_rates`, `inertia_diag_pack`, `atmosphere`, or `cross` |
| Lookup table | `plant` | 0.5 | Contains `lookup_1d` or `lookup_2d` |
| Noise | `sensor` | 1.5 | Contains `random_noise` |
| Quantizer | `sensor` | 1.0 | Contains `quantizer` |
| Noise + delay | `sensor` | 0.5 | `random_noise` plus `unit_delay` or `variable_transport_delay` |
| Discrete filters | `compensator` | 1.5 | ≥ 25% of blocks are `notch_filter`, `discrete_transform`, or `spectrum_peaks` |
| Error + saturation | `controller` | 1.0 | Subtracting `sum` plus `limit`, `saturation_dynamic`, or `rate_limiter` |
| PID-like structure | `controller` | 1.0 | Error sum, integrating/filter block, and gain |
| Own sample time | `controller` | 0.75 | Subsystem sets `sampleTimeSec` |
| Logic | `other` | 1.0 | ≥ 30% of blocks are `if`, `condition`, `edge_detect`, or `relay` |
| Source/sink only | `other` | 3.0 | No inputs or no outputs |
| Loop neighbor context | `actuator` / `plant` / `sensor` / `controller` | 1.0–1.5 | Position relative to neighbor roles on parent sheet |

On FPV Vehicle (with no `subsystemFunction` set manually), all `Main` subsystems classify with confidence 0.97–1.00: `FlightController` (`controller`), `Motor_*` (`actuator`), `Battery` and `Frame` (`plant`), `Sensors` (`sensor`).

## 4. Reproducing Measurements

```bash
# Score current shipped layout against ELK with shipped options
npm run obliq:layout -- reference-models/fpv-vehicle.json --report \
  --resize-subsystems --port-labels show --hide-block-names

# Compare with Classic engine or override an ELK option
npm run obliq:layout -- reference-models/fpv-vehicle.json --report --engine classic
npm run obliq:layout -- reference-models/fpv-vehicle.json --report --engine elk \
  --elk-option elk.layered.thoroughness=100

# Run golden regression suite
npx jest __tests__/layout-metrics.test.ts
```

## 5. Deferred Work

- **Size of `GpsRescue` (9372 × 5273 px):** Driven by ~20 blocks per layer and long feedback tracks. Reducing it requires splitting `GpsRescue` into nested subsystems rather than changing the layout engine.
- **Learned classifier for `subsystemFunction`:** Needs hundreds of labelled subsystems; rule-based scoring in `subsystemRole.ts` is used instead.
- **Shorter Sheet Label height (45 px vs. 64 px):** Not yet adopted.
- **View toggle for wire hop marks:** Hop marks are always shown.
- **Forward-row vertical alignment on `Main`:** `FlightController`, motors and `Frame` do not sit on one horizontal row.
- **Tidy signal labels speed (~60 s on FPV Vehicle):** Moving ELK/tidy to a Web Worker or reducing trial layouts would shorten run time.
