# ANSI/AIAA R-004-1992 Coordinate & Unit Conventions

All components in `obliq-engineering-core` follow **ANSI/AIAA R-004-1992** (*Recommended Practice for Atmospheric and Space Flight Vehicle Coordinate Systems*).

## 1. Reference Frames

### Local Tangent Frame — NED ($N$)
- $+X_N$: Geodetic North
- $+Y_N$: Geodetic East
- $+Z_N$: Down (along local gravity vertical)

### Body-Fixed Frame — Body ($B$)
- $+X_B$: Forward along vehicle longitudinal reference axis (nose)
- $+Y_B$: Right (starboard)
- $+Z_B$: Down (ventral), completing the right-handed triad

## 2. Attitude Representations

### Direction Cosine Matrix (`dcm_nb`, $C_{B/N}$)
- Signal type: `double[3][3]`
- Passive coordinate transformation from NED to Body:
  $$\mathbf{v}_B = C_{B/N}\,\mathbf{v}_N, \qquad \mathbf{v}_N = C_{B/N}^T\,\mathbf{v}_B$$
- Orthogonal and right-handed: $C_{B/N}^T C_{B/N} = I$, $\det(C_{B/N}) = +1$.

### Euler Angles (`euler_ned_rad`, $[\phi, \theta, \psi]^T$)
- Signal type: `double[3]` (and scalar ports `phi_rad`, `theta_rad`, `psi_rad`)
- Units: **radians**
- Intrinsic ZYX (3-2-1) rotation sequence from NED to Body:
  1. Yaw $\psi$ about $+Z_N$
  2. Pitch $\theta$ about intermediate $+Y'$
  3. Roll $\phi$ about final $+X_B$
- Explicit matrix:
  $$C_{B/N} = R_x(\phi)\,R_y(\theta)\,R_z(\psi)$$

### Unit Quaternion (`quat_nb`, $q_{B/N}$)
- Signal type: `double[4][1]` (column matrix matching `obliq-2` built-in orientation blocks)
- Scalar-first ordering: $q = [q_0, q_1, q_2, q_3]^T$ with $q_0^2 + q_1^2 + q_2^2 + q_3^2 = 1$.
- Kinematics from body angular rates $\boldsymbol{\omega}_B = [P, Q, R]^T$ (`rad/s`):
  $$\dot{q} = \frac{1}{2}\begin{bmatrix} 0 & -P & -Q & -R \\ P & 0 & R & -Q \\ Q & -R & 0 & P \\ R & Q & -P & 0 \end{bmatrix} q$$

## 3. AIAA Aerodynamic Wind Angles

Given body-axis air-relative velocity $\mathbf{v}_{a,B} = [u, v, w]^T = C_{B/N}(\mathbf{v}_N - \mathbf{w}_N)$ and true airspeed $V = \sqrt{u^2 + v^2 + w^2}$:

- Angle of attack: $\alpha = \operatorname{atan2}(w, u)$ (positive when air approaches from below the nose, i.e., $w > 0$)
- Sideslip angle: $\beta = \operatorname{asin}\!\bigl(\operatorname{clamp}(v / V, -1, 1)\bigr)$ (positive when relative wind approaches from starboard, i.e., $v > 0$)
- Below `v_min_mps` (default $10^{-6}\text{ m/s}$), $\alpha$ and $\beta$ output `0`.

## 4. Rigid-Body 6-DOF Equations (Fixed Mass)

- Translational kinematics and dynamics (in NED):
  $$\dot{\mathbf{v}}_N = \frac{1}{m}\,C_{B/N}^T\,\mathbf{F}_B + \mathbf{g}_N, \qquad \dot{\mathbf{p}}_N = \mathbf{v}_N$$
  where $\mathbf{F}_B$ is total external non-gravitational force in body axes and $\mathbf{g}_N$ (`gravity_ned_mps2`) is a required input vector so flat-Earth or high-fidelity WGS84/J2/EGM gravity models plug directly into the same interface.
- Rotational dynamics (in Body, general 3×3 inertia tensor $J$):
  $$\dot{\boldsymbol{\omega}}_B = J^{-1}\!\bigl(\mathbf{M}_B - \boldsymbol{\omega}_B \times (J\,\boldsymbol{\omega}_B)\bigr)$$
