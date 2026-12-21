#pragma once
/* Existing AeroDT entry points; link the pilot and/or manual library as needed.
   Cdecl, caller-owned double arrays, opaque single-owner handles.
   The SDK does not own buffers returned by *_error / *_observation / *_status. */
#ifdef __cplusplus
extern "C" {
#endif
int aerodt_pilot_abi(void); /* 7 in this bundle */
const char* aerodt_pilot_error(void);
void* aerodt_pilot_create(const double* points_6_columns, int count,
                          double yaw_deg, double arrival_yaw_deg);
void* aerodt_pilot_create_tuned(const double* points, int count, double yaw_deg,
                               double arrival_yaw_deg, const double* tuning, int tuning_count);
int aerodt_pilot_step(void* handle, double seconds, const double* hold_ned_or_null, double* out_17);
void aerodt_pilot_destroy(void* handle);
const char* aerodt_pilot_actuator_observation_v1(void* handle);
int aerodt_pilot_control_surfaces(void* handle, double* out_4, int count);
int aerodt_pilot_set_landing_yaw(void* handle, double degrees);
const char* aerodt_pilot_guidance_status(void* handle, int* waypoint, int* mutable_yaw);
int aerodt_pilot_replace_arrival(void* handle, int expected_index, int first,
                                 const double* points, int size, double yaw_deg);
int aerodt_pilot_traffic(void* handle, double right_m, double speed_factor);

const char* aerodt_manual_error(void);
void* aerodt_manual_create(double yaw_deg);
/* inputs: throttle, roll, pitch, wing 0/1, yaw; steps integer 0..25. */
int aerodt_manual_step_v2(void* handle, const double* input_5, int steps, double* out_13);
void aerodt_manual_destroy(void* handle);
int aerodt_manual_surface(void* handle, double down);
int aerodt_manual_deck(void* handle, const double* north_east_pairs, int count, double down);
int aerodt_manual_control_surfaces(void* handle, double* out_4, int count);
int aerodt_manual_guidance(void* handle, int enabled, double heading_deg, double down, double speed);
int aerodt_manual_operating_speed(void* handle, double speed);
double aerodt_manual_collective(void* handle);
const char* aerodt_manual_actuator_observation_v1(void* handle);
#ifdef __cplusplus
}
#endif
