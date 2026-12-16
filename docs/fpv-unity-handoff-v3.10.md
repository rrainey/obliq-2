# FPV Vehicle Hand-Off Brief for `obliq-fpv-unity` (obliq-2 v3.10.0)

This brief lists the breaking C interface and continuous-state renames in `FPV_Vehicle` for obliq-2 v3.10.0 (GitHub issue [#3](https://github.com/rrainey/obliq-2/issues/3)). All signal and continuous-state names in `FPV Vehicle` now carry explicit unit suffixes per `CLAUDE.md`. **Simulation physics and numeric outputs do not change.**

Update `native/src/fpv_sim.c`, `FpvOsd`, the HUD bindings, and `docs/obliq-handoff.md` in `obliq-fpv-unity` after re-exporting `reference-models/fpv-vehicle.json`.

## 1. Input Port Rename (`FPV_Vehicle_inputs_t`)

| Before | After | C Type | Unit |
|---|---|---|---|
| `wind_ned` | `wind_ned_mps` | `double[3]` | m/s |

Unchanged inputs: `sticks`, `gnss_env`, `grid_convergence_deg`, `rc_link_valid`, `failsafe_procedure`.

## 2. Output Port Renames (`FPV_Vehicle_outputs_t` — 41 → 43 fields)

| Before | After | C Type | Unit / Notes |
|---|---|---|---|
| `battery_voltage` | `battery_V` | `double` | V |
| `battery_current` | `battery_A` | `double` | A |
| `battery_mah_drawn` | `battery_drawn_mAh` | `double` | mAh |
| `imu_gyro` | `imu_gyro_radps` | `double[3]` | rad/s |
| `imu_accel` | `imu_accel_mps2` | `double[3]` | m/s² |
| `mag` | `mag_uT` | `double[3]` | µT |
| `pressure` | `pressure_Pa` | `double` | Pa |
| `gnss_pos` | `gnss_pos_m` | `double[3]` | m `[north, east, alt MSL]` |
| `gnss_vel_ned` | `gnss_vel_ned_mps` | `double[3]` | m/s |
| `gnss_course[0..1]` | `gnss_track_deg[0..1]` | `double[2]` | deg `[true, magnetic]` |
| `gnss_course[2]` | `gnss_ground_speed_mps` | `double` | m/s (split from `gnss_course`) |
| `gnss_course[3]` | `gnss_track_valid` | `double` | `0`/`1` flag (split from `gnss_course`) |
| `pos_ned` | `pos_ned_m` | `double[3]` | m |
| `vel_ned` | `vel_ned_mps` | `double[3]` | m/s |
| `euler` | `euler_rad` | `double[3]` | rad |
| `omega` | `omega_radps` | `double[3]` | rad/s |
| `accel` | `accel_mps2` | `double[3]` | m/s² |
| `motor_omega` | `motor_omega_radps` | `double[4]` | rad/s |
| `rate_setpoint` | `rate_setpoint_dps` | `double[3]` | deg/s |
| `euler_est` | `euler_est_rad` | `double[3]` | rad |
| `alt_est` | `alt_est_m` | `double` | m |
| `vario_est` | `vario_est_mps` | `double` | m/s |

Unchanged outputs: `battery_soc`, `gnss_fix`, `quat`, `motor_cmd`, `gyro_dps`, `quat_est`, `heading_deg`, `fc_armed`, `fc_angle_mode`, `fc_airmode`, `home_valid`, `home_distance_m`, `home_bearing_deg`, `fc_mode`, `fc_warnings`, `failsafe_stage`, `gps_heading_ok`, `alt_hold_active`, `pos_hold_active`, `rescue_active`, `rescue_phase`.

## 3. Continuous-State Field Renames (`fpv_sim_impose_level_hover`)

| Before | After | Scope |
|---|---|---|
| `states.Frame_p_ned_states[3]` | `states.Frame_p_ned_m_states[3]` | `FPV_Vehicle_t` |
| `states.Frame_v_ned_states[3]` | `states.Frame_v_ned_mps_states[3]` | `FPV_Vehicle_t` |
| `states.Frame_omega_body_states[3]` | `states.Frame_omega_body_radps_states[3]` | `FPV_Vehicle_t` |
| `Motor_RR.states.MotorLag_states` | `Motor_RR.states.MotorLag_radps_states` | Each motor module (`Motor_RR`, `Motor_FR`, `Motor_RL`, `Motor_FL`) |

Unchanged state fields: `states.Frame_q_states[4][1]`, `states.Battery_StateOfCharge_states`, and all discrete hover-trim states listed in [docs/fpv-reference-model.md](fpv-reference-model.md) §7.4.

## 4. Verification Steps in `obliq-fpv-unity`

1. Re-export the C library:
   ```bash
   npm run obliq:cgen -- reference-models/fpv-vehicle.json --out <unity-native-dir> --name FPV_Vehicle --dt 0.0005
   ```
2. Update field names in `native/src/fpv_sim.c`, `FpvOsd`, and HUD bindings using Tables 1–3.
3. Build the native plugin and run the host acceptance checks in `docs/fpv-reference-model.md` §7.4.
