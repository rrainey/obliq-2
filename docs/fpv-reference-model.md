# FPV Quadcopter Reference Model

This document describes the design, parameters, sensor fidelity, tuning results, licensing and C integration contract of the shipped 5-inch FPV quadcopter models built by `scripts/build-fpv-reference-model.ts`.

For the Betaflight behavioral specification, see [docs/fpv-betaflight-gnss-spec.md](fpv-betaflight-gnss-spec.md). For the validation test suite (`test-models/fpv/`), see [docs/fpv-hud-gnss-test-plan.md](fpv-hud-gnss-test-plan.md). For seeding and PDF exports, see [reference-models/README.md](../reference-models/README.md).

## 1. Shipped Models and Packaging

`scripts/build-fpv-reference-model.ts` builds three shipped models (and their vector PDFs) in `reference-models/`:

- **`fpv-vehicle.json` (FPV Vehicle):** The standalone 5-inch quadcopter vehicle on one top-level sheet (`Main`, 28 sheets total), with 6 Input Ports and 43 Output Ports. Designed to be embedded via a Model Reference block or exported as a C library.
- **`fpv-demo-flight.json` (FPV Demo Flight):** Embeds FPV Vehicle, flies a take-off, hover, angle-mode bank/pitch/yaw demo from Prairie Creek Park, and checks 19 Assert blocks.
- **`fpv-acro-rate-step.json` (FPV Acro Rate Step):** Embeds FPV Vehicle, runs an acro roll-rate step and reversal, and checks 6 Assert blocks.

The same script builds the 26 validation models in `test-models/fpv/` (not seeded into My Models). Do not edit generated `.json` or `.pdf` files by hand; edit the builder and run:

```bash
npx tsx --tsconfig tsconfig.json scripts/build-fpv-reference-model.ts
```

When `openStorage()` creates a new local store (`~/.config/obliq-2` or `$OBLIQ_HOME`), it imports each `*.json` file in `reference-models/` once (`src/lib/server/storage/referenceModels.ts`). Existing stores can import them via **My Models → Import Model**.

## 2. Licensing Rules and Sources

- **Port with attribution:** MIT, BSD-3 and Apache-2.0 code (Flightmare, agile_flight, RotorPy, PX4, Kalibr, RotorS/PX4 Gazebo plugins, x-io Fusion).
- **Behavior and equations only, no code:** GPL/LGPL sources (Betaflight, ArduPilot, Crazyflie, Madgwick legacy C).
- **Not usable:** MathWorks Parrot Minidrone / Drone Reference App.
- **Public domain:** NOAA/BGS WMM2025 coefficients (`scripts/data/WMM2025.COF`, evaluated by `scripts/lib/wmm.ts`, verified against all 100 NOAA test values).

Primary sources:
- **Flightmare / agile_flight (`kingfisher.yaml`)** (MIT): rigid-body equations and 5-inch quadcopter parameters, cross-checked against NeuroBEM (Bauersfeld et al., RSS 2021) and Kaufmann et al. (2022).
- **Betaflight 2025.12** (GPL-3, behavior reference only): rates, PID, gyro filter chain, Mahony estimator, baro/GPS altitude blend, failsafe, Alt Hold, Pos Hold, GPS Rescue, OSD.
- **Mahony, Hamel & Pflimlin** (IEEE TAC 2008) & **Mahony, Kumar & Corke** (IEEE RAM 2012): explicit complementary filter on SO(3).
- **Groves** (*Principles of GNSS, Inertial, and Multisensor Integrated Navigation Systems*, 2nd ed.) & **Kalibr** (BSD-3): GNSS navigation-filter error spectrum and IMU noise model.
- **Datasheets:** TDK ICM-42688-P (DS-000347, Rev 1.6), Bosch BMP280, Infineon DPS310, iSentek IST8310, u-blox M10 class.

## 3. Conventions and Site

- **Frames:** Grid-aligned NED world frame (matches Unity host frame); FRD body frame (`x` forward, `y` right, `z` down); scalar-first quaternion (`quat_to_dcm` gives `C_bn`, NED → body). True-north outputs (`heading_deg`, `home_bearing_deg`, `gnss_vel_ned_mps`, `gnss_track_deg[0]`) apply grid convergence `γ`.
- **Site (Prairie Creek Park, Texas):** `32.98562480100526° N`, `96.71872529973575° W`, field elevation `178.133 m` NAVD88. NED `z = 0` is `0 m` MSL; the field plane is `z = −178.133 m`. Grid convergence `γ = +1.2425°` (grid north east of true north).
- **Magnetic field (WMM2025, epoch 2026.80):** North `23.066 µT`, East `1.001 µT`, Down `41.901 µT` (declination `2.48° E`, inclination `61.15°`), rotated into grid NED by `γ`.
- **Motor order (Betaflight Quad X):** `0` rear-right (`Motor_RR`), `1` front-right (`Motor_FR`), `2` rear-left (`Motor_RL`), `3` front-left (`Motor_FL`) at `x = ±0.0775 m`, `y = ±0.10 m`. Front-right and rear-left spin CCW from above (+M_z yaw reaction).
- **Mixer sign:** In FRD, positive pitch (nose up, `+M_y`) needs more front thrust, opposite Betaflight's internal pitch convention, so the mixer's pitch column is negated (`MIXER` in the builder).
- **Step rate:** Plant integrates with RK4 at `dt = 0.0005 s` (2 kHz). IMU and FlightController run at 2 kHz (`FC.ts = 0.0005 s`); magnetometer and altitude/autopilot loops run at 100 Hz; barometer at 50 Hz; GNSS at 10 Hz.

## 4. Plant Architecture

### 4.1 Rigid Frame (`Frame`)

- Mass `m = 0.75 kg`; inertia `J = diag(2.5, 2.1, 4.3) × 10⁻³ kg·m²`.
- Linear aerodynamic drag `k_v = (0.3, 0.3, 0.15) N·s/m` driven by air-relative velocity (`vel_ned_mps − wind_ned_mps`).
- Rotor-inertia yaw reaction torque `M_z += Σ s_i · J_r · ω̇_i` with `J_r = 8.5 × 10⁻⁶ kg·m²` (est.).
- Ground contact at field plane `z = −178.133 m`: one-sided spring-damper (`k = mg / 1 mm`, `c = 150 N·s/m`), viscous horizontal friction, and landing-leg righting torque (est.).

### 4.2 Motors (`Motor_RR`, `Motor_FR`, `Motor_RL`, `Motor_FL`)

Implemented as one shared `segregated_atomic` definition (`Motor_RR`) plus three subsystem references:
- First-order rotor lag `τ = 33 ms`.
- `T = c_l · ω²` with `c_l = 1.563 × 10⁻⁶ N/(rad/s)²`, `ω_max = √(8.5 / c_l) ≈ 2332 rad/s` (8.5 N max thrust at 16.8 V), scaling with battery voltage `V / 16.8 V`.
- Yaw drag torque `Q = κ · T` with `κ = 0.0122 m` (Kaufmann et al. 2022; `kingfisher.yaml` uses `0.022 m`).
- Motor power `P = κ · T · ω / η` (`η = 0.8`, est.).

### 4.3 Battery (`Battery`)

- 4S 1300 mAh LiPo: resting open-circuit voltage lookup table vs. state of charge (est.), `0.02 Ω` internal resistance (est.), state of charge integrated from current, and `battery_drawn_mAh = (1 − SOC) × 1300`.
- Motors read the previous step's voltage (`unit_delay`) to avoid an algebraic loop across segregated motor modules.

## 5. Sensors and Vibration

### 5.1 IMU Signal Path (TDK ICM-42688-P, DS-000347 Rev 1.6)

- **One-sided noise density:** Random Noise uses `σ = N / √(2·Ts)` (RMS = `N · √bandwidth`). Gyro `N = 2.8 mdps/√Hz` (`4.9 × 10⁻⁵ rad/s/√Hz`), accelerometer `N = 70 µg/√Hz`.
- **Anti-alias filter (`ImuFrontEnd`):** Adds noise and vibration at the plant step, then applies a 2nd-order 258 Hz Butterworth low-pass filter (`GYRO_AAF_DELT = 6` / Betaflight `gyro_hardware_lpf = NORMAL`; Butterworth shape is an assumption). Pre-quantization RMS gyro noise is `0.046 dps`; filter lag is ~0.87 ms.
- **Output registers (`IMU`):** Applies turn-on biases (est.), 16-bit quantization, and saturation (`±2000 dps`, `±16 g`) at the IMU output rate (2 kHz).
- **Oversampling path:** When `SENSORS.imu.ts < FC.ts`, a `GyroDownsample` subsystem runs LPF2 at the IMU rate; at equal rates (shipped 2 kHz / 2 kHz), LPF2 stays in `GyroFilters`.
- **Not modelled:** Chip UI filter (Betaflight sets low latency), noise above plant Nyquist, random-walk bias drift, axis misalignment, lever arm.
- **Build modes:** `sensors: 'modelled'` (full path + vibration), `'noiseless'` (filters only, for stability sweeps), `'ideal'` (no filters or noise).

### 5.2 Airframe Vibration (`SENSORS.vibration`)

Added before the anti-alias filter when `sensors: 'modelled'`; amplitudes scale with rotor speed squared (est., scaled from Oscar Liang's 4S 5-inch Betaflight 4.3.1 practice log):
- Rotor harmonics: `2`, `3`, `1 deg/s` per rotor at `1×`, `2×`, `3×` rotor speed (at 175 Hz).
- Broadband motion: `0.03 deg/s/√Hz`.
- Frame resonance: `225 Hz`, `Q = 8`, gain `2`.
- Axis shares: `1.0` roll, `0.75` pitch, `0.5` yaw; accelerometer `0.1 m/s²` per `deg/s` (est.).

### 5.3 Magnetometer, Barometer, and GNSS

| Sensor | Rate | Model |
|---|---|---|
| Magnetometer (IST8310) | 100 Hz | `C_bn · R(γ) · m_WMM + b_hard + n` (`0.4 µT` noise, `0.3 µT` LSB, est.). Disabled when `magnetometer: false`. |
| Barometer (BMP280/DPS310) | 50 Hz | U.S. Standard Atmosphere 1976 (`Atmosphere` block at altitude MSL `−z`), `1.3 Pa` noise, `30 ms` PT1 lag initialized at field pressure (`99203.341 Pa`). |
| GNSS (u-blox M10 class) | 10 Hz | Two-pole filtered error spectrum scaled by `HDOP`/`VDOP` and `UERE scale`: slow 60 s Gauss–Markov through a 5 s pole (~0.7 cm/fix drift) plus fast 0.5 s two-pole navigation-filter residual (~2.4 cm/fix step, matching Groves Kalman-filter bounds). Quantized to `1 cm` position and `1 cm/s` velocity. Fix rules: `<3` sats = no fix (hold), `3` sats = 2D (hold alt, `vd = 0`), `≥4` sats = 3D, `1.0 s` (10-sample) reacquisition timer. |

## 6. Flight Controller and Tuning

### 6.1 Control Chain

- **Rates:** Betaflight "Actual" rates (`center = 70 dps`, `max = 670 dps`, `expo = 0`).
- **Gyro chain (2 kHz):** `LPF2 (500 Hz)` → `RPM filter` (3 harmonics × 4 motors, `Q = 5`, 150 Hz PT1 on rotor speed, fades below 100 Hz) → `LPF1 (250 Hz)` → `Dynamic notch` (3 notches/axis, `Q = 3`, 100–600 Hz, tracked by `Spectrum Peaks` 72-sample sliding DFT). Not modelled: D-term notches, dynamic gyro/D-term LPF.
- **Rate PID:** Roll/Pitch/Yaw P `45/47/45`, I `80/84/80`, D `40/46/0` (150 Hz PT1 on measurement, TPA attenuating D), FF `120/125/120`, `iterm_relax` (RP, setpoint, 15 Hz). Mixer: Quad X 4×4 matrix + airmode desaturation + clamp `[0.055, 1.0]`.
- **Estimators:** Mahony attitude filter (`Kp = 0.25`, `Ki = 0`, filtered gyro + 25 Hz PT2 accelerometer gated to `0.9–1.1 g`, yaw-only mag or GPS course-over-ground correction when mag is absent/disabled). Altitude estimator: 100 Hz Betaflight baro + GPS blend (`alt_est_m` relative to arming point, `vario_est_mps` via 1 Hz PT2).
- **Outer loops and safety:** Latched arming with Betaflight pre-arm checks, 2-stage failsafe (`0` DROP, `1` AUTO-LAND, `2` GPS-RESCUE), Angle Mode, Altitude Hold, Position Hold, GPS Rescue, and OSD flags/warnings (see [docs/fpv-betaflight-gnss-spec.md](fpv-betaflight-gnss-spec.md)).

### 6.2 Tuned Gains vs. Betaflight Defaults

Only Betaflight configuration parameters are tuned; algorithms follow Betaflight:

| Loop | Setting | Betaflight default | Tuned value | Effect |
|---|---|---|---|---|
| Rate | `iterm_relax` | RP, setpoint, 15 Hz | Enabled | Cuts 124 dps roll-step overshoot from 29% to 20% |
| Rate | D (roll / pitch) | 30 / 34 | 40 / 46 | 18.1% / 16.4% overshoot with notch filters and TPA |
| Angle | `angle_p` | 50 | 80 | 15° step reaches 90% in 0.28 s (was 0.46 s), zero overshoot |
| Altitude | `ap_altitude_p/i/d/f` | 15 / 15 / 15 / 15 | 30 / 15 / 40 / 30 | 0.6 m climb overshoot (was 2.1 m), 0.3 m hover RMS |
| Position | `ap_position_p/i/d/a` | 30 / 30 / 30 / 30 | 40 / 60 / 40 / 30 | Settles within 1 m in 1.2 s ideal (0.4 m RMS with GNSS) |
| Rescue | `gps_rescue_velocity_p/i/d` | 8 / 40 / 12 | 4 / 30 / 4 | Cuts FLY_HOME pitch jitter from 1.49° to 0.54° (mean over 7 airframes × 3 seeds) |
| Rescue | `gps_rescue_pitch_cutoff` | 75 (0.75 Hz) | 50 (0.5 Hz) | Smooths differenced 10 Hz GNSS velocity noise |
| Rescue | `gps_rescue_roll_mix` | 150 | 50 | Reduces near-home bearing-noise roll jitter (0.82° → 0.29° in DESCENT) |

### 6.3 Mass-Configuration Sweep (`scripts/fpv-tuning-sweep.ts`)

Enforced by `__tests__/reference-models/fpv-tuning.test.ts` on a 124 deg/s step (1 ms ramp, full battery, TPA + IMU filter + notch filters active):

| Airframe | Mass (kg) | T/W | Hover (µs) | Overshoot R/P/Y (%) | t90 R/P (ms) | Unstable gain R/P | Motor SD w/ vib (‰) |
|---|---:|---:|---:|---|---:|---:|---:|
| `smallerPack` (−80 g) | 0.67 | 5.17 | 1410 | 17.4 / 15.5 / 7.7 | 37.0 / 38.5 | 8 / 8 | 2.20 |
| `baseline` | 0.75 | 4.62 | 1438 | 18.1 / 16.4 / 7.9 | 36.5 / 38.5 | 8 / 8 | 2.45 |
| `frontCamera` (+60 g) | 0.81 | 4.28 | 1458 | 18.8 / 19.8 / 8.8 | 35.5 / 41.5 | 8 / 8 | 2.59 |
| `largerPack` (+90 g) | 0.84 | 4.13 | 1468 | 18.8 / 17.5 / 8.2 | 36.5 / 39.0 | 8 / 8 | 2.73 |
| `frontSensor` (+150 g) | 0.90 | 3.85 | 1487 | 19.6 / 24.7 / 10.4 | 34.5 / 48.0 | 8 / 12 | 2.71 |
| `bellyLoad` (+250 g) | 1.00 | 3.47 | 1518 | 21.1 / 20.9 / 9.2 | 37.5 / 41.5 | 10 / 10 | 3.18 |
| `allUp` | 1.15 | 3.01 | 1562 | 23.5 / 24.5 / 10.4 | 37.0 / 45.0 | 10 / 12 | 3.55 |

Filter contributions on `baseline` with vibration: none `30.33‰` → dynamic notch only `5.16‰` → RPM only `4.06‰` → both `2.45‰`.

## 7. Embedded C Integration Contract (`FPV_Vehicle`)

This section is the standalone contract for C hosts (such as `obliq-fpv-unity`) that embed the exported `FPV_Vehicle` C library (`npm run obliq:cgen -- reference-models/fpv-vehicle.json --out <dir> --dt 0.0005`). Always read and write struct fields by name, never by offset, and check `cgen-manifest.json` after each export.

### 7.1 Inputs (`FPV_Vehicle_inputs_t` — 6 fields)

Write all 6 inputs **before** `FPV_Vehicle_seed_from_inputs()` and on every step (a zeroed `gnss_env` means 0 satellites / no fix; zero `rc_link_valid` triggers failsafe):

| Field | C type | Meaning and units | Typical value |
|---|---|---|---|
| `sticks` | `double[8]` | `[roll, pitch, yaw, throttle, AUX1 angle, AUX2 arm, AUX3 GPS rescue, AUX4 hold]` (sticks `−1..1`, throttle `0..1`, AUX `>0.5` on; AUX4 3-pos: `<0.25` off, `0.25..0.75` Alt Hold, `>0.75` Alt+Pos Hold) | `[0, 0, 0, 0, 0, 0, 0, 0]` |
| `gnss_env` | `double[4]` | `[satellites, HDOP, VDOP, UERE scale]` (`≥3` 2D, `≥4` 3D, `≥8` home; `HDOP ≤ 0` = no fix) | `[14, 0.8, 1.3, 1.0]` |
| `grid_convergence_deg` | `double` | Meridian convergence `γ` (deg), positive when grid north is east of true north | `+1.2425` (Prairie Creek) |
| `rc_link_valid` | `double` | `1` link OK, `0` link lost (on loss, keep the last `sticks` values) | `1` |
| `failsafe_procedure` | `double` | `0` DROP, `1` AUTO-LAND, `2` GPS-RESCUE | `2` |
| `wind_ned_mps` | `double[3]` | Wind velocity in grid NED (m/s) | `[0, 0, 0]` |

### 7.2 Outputs (`FPV_Vehicle_outputs_t` — 43 fields)

All boolean/enum flags are `double`. Truth outputs (`pos_ned_m`, `vel_ned_mps`, `quat`, `euler_rad`) and `euler_est_rad` yaw are in the grid frame; `heading_deg`, `home_bearing_deg`, `gnss_vel_ned_mps` and `gnss_track_deg[0]` are true north (OSD home arrow = `home_bearing_deg − heading_deg`).

| Group | Field | C type | Units / meaning | Rate |
|---|---|---|---|---|
| **Battery (4)** | `battery_V`, `battery_A`, `battery_soc`, `battery_drawn_mAh` | `double` | V, A, 0–1, mAh drawn (1300 mAh pack) | 2 kHz |
| **Sensors (10)** | `imu_gyro_radps`, `imu_accel_mps2`, `mag_uT` | `double[3]` | rad/s, m/s², µT (body frame) | 2 kHz / 100 Hz |
| | `pressure_Pa` | `double` | Barometer pressure (Pa) | 50 Hz |
| | `gnss_pos_m` | `double[3]` | `[grid north m, grid east m, alt m MSL]`, 1 cm (holds when invalid) | 10 Hz |
| | `gnss_vel_ned_mps` | `double[3]` | True-north NED velocity (m/s), 1 cm/s (2D: `vd = 0`) | 10 Hz |
| | `gnss_fix` | `double[3]` | `[fix type 0/2/3, satellites, pDOP]` | 10 Hz |
| | `gnss_track_deg` | `double[2]` | `[track true °, track magnetic °]` | 10 Hz |
| | `gnss_ground_speed_mps`, `gnss_track_valid` | `double` | Ground speed (m/s), track valid flag (`0`/`1`) | 10 Hz |
| **Frame (6)** | `pos_ned_m`, `vel_ned_mps`, `euler_rad`, `omega_radps`, `accel_mps2` | `double[3]` | m (grid NED, `z = −MSL`), m/s, rad (R/P/Y), rad/s, m/s² | 2 kHz |
| | `quat` | `double[4]` | Scalar-first body attitude quaternion `[w, x, y, z]` | 2 kHz |
| **Motors (1)** | `motor_omega_radps` | `double[4]` | Rotor speeds `[RR, FR, RL, FL]` (rad/s) | 2 kHz |
| **FC (22)** | `motor_cmd` | `double[4]` | Motor commands `[0..1]` | 2 kHz |
| | `rate_setpoint_dps`, `gyro_dps`, `euler_est_rad` | `double[3]` | deg/s, deg/s (filtered), rad (estimated) | 2 kHz |
| | `quat_est` | `double[4][1]` | Estimated attitude quaternion | 2 kHz |
| | `heading_deg` | `double` | True heading, `0–360°` | 2 kHz |
| | `fc_armed`, `fc_angle_mode`, `fc_airmode`, `gps_heading_ok` | `double` | Flags (`0` / `1`) | 2 kHz |
| | `home_valid`, `home_distance_m`, `home_bearing_deg` | `double` | Home flag (`0`/`1`), distance (m), true bearing (`0–360°`) | 2 kHz / 10 Hz |
| | `fc_mode`, `fc_warnings`, `failsafe_stage` | `double` | Mode code, warning bitmask, failsafe stage (`0`/`1`/`2`) | 2 kHz |
| | `alt_est_m`, `vario_est_mps` | `double` | Altitude above arming point (m), climb rate (m/s, +up) | 100 Hz |
| | `alt_hold_active`, `pos_hold_active`, `rescue_active`, `rescue_phase` | `double` | Autopilot flags (`0`/`1`) and rescue phase enum | 2 kHz |

### 7.3 Latitude/Longitude Conversion (PROJ)

- Source CRS: read from the DEM sidecar `crs` WKT (do not hard-code an EPSG code). Target CRS: NAD83(2011) geographic (`EPSG:6318`, within ~1 m of WGS-84).
- `easting = origin_easting_m + gnss_pos_m[1]`, `northing = origin_northing_m + gnss_pos_m[0]`, altitude = `gnss_pos_m[2]` (MSL).
- Use `proj_normalize_for_visualization()` or handle latitude-first EPSG axis order. Quantize lat/lon to `1e-7°`.
- Compute `γ` with `proj_factors()` at the origin, convert to degrees, and verify sign against `+1.2425°` (a point 500 m grid-north must have longitude ~`+1.16e-4°` greater than the origin).

### 7.4 Hover Trim and State Rules

- Always keep `dt = 0.0005 s` and restart `time` and `sample_tick` at `0` on reset (multi-rate blocks gate on `sample_tick % (Ts/dt) == 0`).
- All SplitMix64 noise-generator states live inside `FPV_Vehicle_t`, so `memcpy` clones produce identical streams and `_init` re-seeds them.
- Continuous state fields for rigid-body and rotor trim: `Frame_q_states`, `Frame_p_ned_m_states`, `Frame_v_ned_mps_states`, `Frame_omega_body_radps_states`, and `Motor_RR.states.MotorLag_radps_states` (on each motor instance).
- For an armed hover start (`fpv_sim_impose_level_hover`), write these states in addition to the rigid-body/rotor trim states:
  - `Sensors_GNSS_HoldPrev_state[6]` = `[north, east, msl, 0, 0, 0]` (so a no-fix start holds the hover position).
  - `FlightController_Arming_ArmedPrev_state = 1`, `FlightController_Arming_ArmSwitchPrev_state = 1`, `FlightController_Arming_EverArmedPrev_state = 1`.
  - `FlightController_AltHold_ThrottleRaisedPrev_state = 1` (enables Alt/Pos Hold from hover).
  - `FlightController_AltitudeEstimator_BaroOffsetPrev_state` = `(1 − (P/101325)^0.190295) × 44330` at hover pressure `P`, and `GpsZeroValidPrev_state = 0`.
  - Leave `FlightController_Home_ArmedPrev_state = 0` (so home latches on the first step), `AttitudeEstimator_qPrev_state` = identity (grid frame), and all filter, failsafe, rescue and GNSS noise states at their `_init` defaults.
- Host acceptance checks: (1) rest `gnss_fix = [3, 14, 1.526]`; (2) nose-north rest `heading_deg ≈ γ`; (3) rest `gnss_pos_m` within 6 m of `[0, 0, 178.133]`; (4) arming with ≥8 sats sets `home_valid = 1` and `alt_est_m ≈ 0`; (5) dropping to 2 sats sets `gnss_fix[0] = 0` and holds `gnss_pos_m`, returning to 3D after `1.0 s` at 14 sats; (6) PROJ origin and 500 m north checks pass.
