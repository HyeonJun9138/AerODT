#include <filesystem>
#include <fstream>
#include <iterator>
#include <limits>
#include <stdexcept>
#include <string>

#include "aerodt/data/sensor_telemetry_writer.hpp"

void TestSensorTelemetryWriter() {
  namespace contracts = aerodt::engine::contracts;
  const auto path = std::filesystem::temp_directory_path() /
                    "aerodt_sensor_telemetry_test.jsonl";
  std::filesystem::remove(path);
  aerodt::data::SensorTelemetryCounts counts;
  {
    aerodt::data::SensorTelemetryWriter writer(path);
    contracts::SensorFrame frame;
    frame.time.elapsed = std::chrono::milliseconds(20);
    frame.time.step = 7;
    frame.imu.push_back({
        .header = {.sensor_id = "IMU1", .entity_id = "UAM1", .sequence = 1,
                   .time = frame.time},
        .specific_force_sensor_mps2 = {0.0, 0.0, -9.80665},
    });
    frame.gps.push_back({
        .header = {.sensor_id = "GPS", .entity_id = "UAM1", .sequence = 1,
                   .time = frame.time},
        .latitude_deg = 37.5665,
        .longitude_deg = 126.978,
        .altitude_m = 42.0,
        .has_3d_fix = true,
    });
    frame.cameras.push_back({
        .header = {.sensor_id = "DownCamera", .entity_id = "UAM1",
                   .sequence = 1, .time = frame.time},
        .width_px = 400,
        .height_px = 225,
        .horizontal_fov_deg = 90.0,
        .focal_length_x_px = 200.0,
        .focal_length_y_px = 200.0,
        .principal_point_x_px = 199.5,
        .principal_point_y_px = 112.0,
        .enabled_image_types = {0, 2},
    });
    writer.Write(frame);
    // A sensor without an answer: JSON knows no "nan".
    frame.gps.front().altitude_m = std::numeric_limits<double>::quiet_NaN();
    frame.imu.front().specific_force_sensor_mps2 = {std::numeric_limits<double>::infinity(), 0.0, 1.5};
    writer.Write(frame);
    writer.Flush();
    counts = writer.Counts();
  }
  if (counts.frames != 2 || counts.imu != 2 || counts.gps != 2 ||
      counts.cameras != 2) {
    throw std::runtime_error("Telemetry writer sample counts are incorrect.");
  }
  std::ifstream stream(path);
  const std::string text((std::istreambuf_iterator<char>(stream)),
                         std::istreambuf_iterator<char>());
  stream.close();
  if (text.find("\"sensor_id\":\"IMU1\"") == std::string::npos ||
      text.find("\"has_3d_fix\":true") == std::string::npos ||
      text.find("\"enabled_image_types\":[0,2]") == std::string::npos) {
    throw std::runtime_error("Telemetry writer omitted a native sensor field.");
  }
  if (text.find("\"altitude_m\":42,") == std::string::npos ||
      text.find("\"altitude_m\":null,") == std::string::npos ||
      text.find("[null,0,1.5]") == std::string::npos ||
      text.find("nan") != std::string::npos ||
      text.find("inf") != std::string::npos) {
    throw std::runtime_error("Telemetry writer wrote a number that JSON does not know.");
  }
  std::filesystem::remove(path);
}
