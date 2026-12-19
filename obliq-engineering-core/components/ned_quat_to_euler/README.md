# NED Quat to Euler (`ned_quat_to_euler`)

Extracts **ANSI/AIAA R-004-1992** intrinsic ZYX (3-2-1) Euler angles $[\phi, \theta, \psi]^T$ in **radians** from a scalar-first NED-to-Body quaternion $q_{B/N}$ (`double[4][1]`).

## Behavior

- Normalizes `quat_nb` before extraction so unnormalized inputs yield exact angles.
- At gimbal lock ($\theta = \pm \pi/2$), sets $\psi = 0$ and solves $\phi$ consistently so the reconstructed DCM matches the input attitude.
- All outputs are in **radians**; use a radian-to-degree conversion downstream when degrees are needed.
