#include "esrgan.hpp"

#include <chrono>
#include <cstdlib>
#include <iostream>
#include <vector>

int main(int argc, char** argv) {
  const char* path = argc > 1 ? argv[1] : "/workspace/public/models/slim-2x/group1-shard1of1.bin";
  const int n = argc > 2 ? std::atoi(argv[2]) : 16;
  const int scale = argc > 3 ? std::atoi(argv[3]) : 2;
  std::vector<uint8_t> rgba(static_cast<size_t>(n) * n * 4);
  for (int i = 0; i < n * n; i += 1) {
    rgba[i * 4] = static_cast<uint8_t>(i * 3);
    rgba[i * 4 + 1] = static_cast<uint8_t>(255 - i);
    rgba[i * 4 + 2] = 40;
    rgba[i * 4 + 3] = 255;
  }
  std::vector<uint8_t> out;
  int w = 0, h = 0;
  std::string error;
  const auto start = std::chrono::steady_clock::now();
  if (!enhanceRgb(rgba.data(), n, n, scale, path, out, w, h, error, nullptr)) {
    std::cerr << error << "\n";
    return 1;
  }
  const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count();
  if (w != n * scale || h != n * scale || out.size() != static_cast<size_t>(w) * h * 4) {
    std::cerr << "size " << w << "x" << h << "\n";
    return 1;
  }
  int varied = 0;
  for (size_t i = 4; i < out.size(); i += 4) if (out[i] != out[0]) varied += 1;
  std::cout << "ok " << w << "x" << h << " varied " << varied << " ms " << ms << "\n";
  return varied > 0 ? 0 : 1;
}
