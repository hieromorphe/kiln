#pragma once

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

// Runs the same slim ESRGAN weights the web app uses for Fast 2x and Fast 4x.
bool enhanceRgb(
    const uint8_t* rgba,
    int width,
    int height,
    int scale,
    const std::string& weightsPath,
    std::vector<uint8_t>& outRgba,
    int& outWidth,
    int& outHeight,
    std::string& error,
    std::function<void(float, const char*)> progress);
