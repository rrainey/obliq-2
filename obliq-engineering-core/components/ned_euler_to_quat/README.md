# NED Euler to Quat (`ned_euler_to_quat`)

Converts **ANSI/AIAA R-004-1992** intrinsic ZYX Euler angles $(\phi, \theta, \psi)$ in **radians** into a normalized scalar-first NED-to-Body quaternion $q_{B/N} = [q_0, q_1, q_2, q_3]^T$ (`double[4][1]`).

## Ports

| Direction | Name | Type | Unit | Default | Description |
|---|---|---|---|---|---|
| Input | `phi_rad` | `double` | rad | `0.0` | Roll angle |
| Input | `theta_rad` | `double` | rad | `0.0` | Pitch angle |
| Input | `psi_rad` | `double` | rad | `0.0` | Yaw/heading angle |
| Output | `quat_nb` | `double[4][1]` | 1 | — | Unit NED-to-Body quaternion |
