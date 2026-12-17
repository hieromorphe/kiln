#pragma once

#include "mesh.hpp"

#include <cstdint>

// Drops triangles whose samples all sit on blank border padding.
// Returns how many triangles were removed. Real surfaces stay.
int trimEmptyPadding(Mesh& mesh, const uint8_t* rgba, int width, int height, bool force = false);
