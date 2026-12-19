# Rigid Body 6-DOF (Fixed Mass) (`rigid_body_6dof_fixed`)

Fixed-mass, quaternion-based 6-DOF rigid-body kinematics and Newton-Euler dynamics following **ANSI/AIAA R-004-1992**.

## Equations of Motion

- **Translation (NED):**
  $$\dot{\mathbf{v}}_N = \frac{1}{m}\,C_{B/N}^T\,\mathbf{F}_B + \mathbf{g}_N, \qquad \dot{\mathbf{p}}_N = \mathbf{v}_N$$
- **Rotation (Body, general 3×3 inertia tensor $J$):**
  $$\dot{\boldsymbol{\omega}}_B = J^{-1}\!\bigl(\mathbf{M}_B - \boldsymbol{\omega}_B \times (J\,\boldsymbol{\omega}_B)\bigr)$$
- **Attitude (scalar-first quaternion with Baumgarte norm stabilization):**
  $$\dot{q} = \tfrac{1}{2}\,\Omega(\boldsymbol{\omega}_B)\,q_n + k_q\,(q_n - q), \qquad q_n = \frac{q}{\|q\|}$$

## Design Notes

- `gravity_ned_mps2` is a **required input** so flat-Earth gravity or future WGS84 / J2 / EGM gravity models connect explicitly.
- Supports arbitrary invertible 3×3 inertia tensors (including off-diagonal products of inertia $I_{xy}, I_{xz}, I_{yz}$).
- Includes an embedded runtime `Assert` confirming unit quaternion norm at every step.
