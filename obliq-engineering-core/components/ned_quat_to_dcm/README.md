# NED Quat to DCM (`ned_quat_to_dcm`)

Converts a scalar-first unit quaternion $q_{B/N} = [q_0, q_1, q_2, q_3]^T$ (`double[4][1]`) to the passive **ANSI/AIAA R-004-1992** NED-to-Body direction cosine matrix $C_{B/N}$ (`double[3][3]`).

## Behavior

1. Normalizes the input quaternion ($q_n = q / \max(\|q\|, 10^{-12})$) so slightly drifted or non-unit inputs still yield an orthogonal matrix ($C_{B/N}^T C_{B/N} = I$, $\det(C_{B/N}) = +1$).
2. Transforms NED vectors into Body axes via $\mathbf{v}_B = C_{B/N}\,\mathbf{v}_N$.

## Ports

| Direction | Name | Type | Unit | Description |
|---|---|---|---|---|
| Input | `quat_nb` | `double[4][1]` | 1 | Scalar-first NED-to-Body quaternion |
| Output | `dcm_nb` | `double[3][3]` | 1 | Passive NED-to-Body DCM $C_{B/N}$ |
