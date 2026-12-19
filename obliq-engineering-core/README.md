# Obliq Engineering Core

Starter engineering component library for `obliq-2` following **ANSI/AIAA R-004-1992** coordinate system standards.

## Scope & Direction

This initial release (`v0.1.0`) provides five verified kinematics, orientation transform, and aerodynamics components:

| Component ID | Category | Summary |
|---|---|---|
| `rigid_body_6dof_fixed` | Kinematics | Fixed-mass quaternion 6-DOF rigid-body dynamics with full 3×3 inertia tensor and required NED gravity input |
| `ned_quat_to_euler` | Transforms | NED quaternion (`double[4][1]`) to intrinsic ZYX Euler angles (`rad`) |
| `ned_euler_to_quat` | Transforms | Intrinsic ZYX Euler angles (`rad`) to normalized NED quaternion (`double[4][1]`) |
| `ned_quat_to_dcm` | Transforms | NED quaternion (`double[4][1]`) to AIAA NED-to-Body direction cosine matrix $C_{B/N}$ (`double[3][3]`) |
| `wind_angles` | Aerodynamics | NED DCM + NED velocity (+ optional NED wind) to AIAA $\alpha, \beta$ wind angles, airspeed, and body velocity |

Future releases will build on these interfaces with Earth and space environment models (WGS84, J2, EGM, WMM, IGRF) and multi-frame coordinate transforms (ECI, ECEF, Geodetic, NED, Body, Wind).

## Coordinate & Unit Conventions

See [docs/coordinate-conventions.md](docs/coordinate-conventions.md) for full definitions:

- **Frames:** NED ($+X$ North, $+Y$ East, $+Z$ Down) and Body ($+X$ Forward, $+Y$ Right, $+Z$ Down).
- **Attitude:** Scalar-first unit quaternion $q_{B/N} = [q_0, q_1, q_2, q_3]^T$ (`double[4][1]`), passive NED-to-Body DCM $C_{B/N}$ (`double[3][3]`), and intrinsic ZYX Euler sequence $(\psi \to \theta \to \phi)$.
- **Units:** SI base units and **radians** on canonical angular interfaces (`_rad`, `_radps`, `_radps2`, `_m`, `_mps`, `_mps2`, `_N`, `_Nm`, `_kg`, `_kgm2`). Degree outputs (`alpha_deg`, `beta_deg`) are explicitly suffixed `_deg`.

## Using This Library in `obliq-2`

This library is bundled in the `obliq-2` repository at `obliq-engineering-core/` and is automatically discovered when `obliq-2` runs from the repository root.

Run all native C component tests:

```bash
# From the obliq-2 repository:
npm run obliq:lib -- test obliq-engineering-core
```
