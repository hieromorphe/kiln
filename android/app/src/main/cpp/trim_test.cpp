#include "trim.hpp"

#include <cstdint>
#include <iostream>
#include <vector>

static void fill(std::vector<uint8_t>& image, int w, int h, int x0, int y0, int x1, int y1, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
  for (int y = y0; y < y1; y += 1) {
    for (int x = x0; x < x1; x += 1) {
      uint8_t* p = image.data() + (static_cast<size_t>(y) * w + x) * 4;
      p[0] = r;
      p[1] = g;
      p[2] = b;
      p[3] = a;
    }
  }
}

static Mesh triangle(float u0, float v0, float u1, float v1, float u2, float v2) {
  Mesh mesh;
  mesh.ok = true;
  mesh.hasUv = true;
  mesh.position = {0, 0, 0, 1, 0, 0, 0, 1, 0};
  mesh.uv = {u0, v0, u1, v1, u2, v2};
  mesh.indices = {0, 1, 2};
  return mesh;
}

static int fail(const char* message) {
  std::cerr << message << "\n";
  return 1;
}

int main() {
  constexpr int n = 96;
  std::vector<uint8_t> image(static_cast<size_t>(n) * n * 4, 255);
  fill(image, n, n, 0, 0, n, n, 240, 240, 240, 255);
  for (int y = 0; y < n; y += 1) {
    for (int x = 0; x < n; x += 1) {
      const bool ring = (x >= 24 && x < 34) || (y >= 24 && y < 34) || (x >= 62 && x < 72) || (y >= 62 && y < 72);
      const bool interior = x >= 34 && x < 62 && y >= 34 && y < 62;
      if (!ring && !interior) continue;
      uint8_t* p = image.data() + (static_cast<size_t>(y) * n + x) * 4;
      if (ring) {
        p[0] = static_cast<uint8_t>((x * 17 + y * 9) % 200);
        p[1] = static_cast<uint8_t>((x * 5 + 40) % 180);
        p[2] = static_cast<uint8_t>((y * 13 + 20) % 160);
      }
      p[3] = 255;
    }
  }

  Mesh padding = triangle(0.02f, 0.02f, 0.05f, 0.02f, 0.02f, 0.05f);
  padding.position.insert(padding.position.end(), {4, 0, 0, 5, 0, 0, 4, 1, 0});
  padding.uv.insert(padding.uv.end(), {0.45f, 0.45f, 0.55f, 0.45f, 0.45f, 0.55f});
  padding.indices = {0, 1, 2, 3, 4, 5};
  if (trimEmptyPadding(padding, image.data(), n, n) != 1 || meshTriangles(padding) != 1) return fail("padding triangle should drop");

  Mesh wall = triangle(0.45f, 0.45f, 0.55f, 0.45f, 0.45f, 0.55f);
  if (trimEmptyPadding(wall, image.data(), n, n) != 0 || meshTriangles(wall) != 1) return fail("flat interior wall should stay");

  Mesh joined = triangle(0.02f, 0.02f, 0.05f, 0.02f, 0.02f, 0.05f);
  joined.position.insert(joined.position.end(), {2, 0, 0, 3, 0, 0, 2, 1, 0});
  joined.uv.insert(joined.uv.end(), {0.45f, 0.45f, 0.55f, 0.45f, 0.45f, 0.55f});
  joined.indices = {0, 1, 2, 2, 3, 4};
  if (trimEmptyPadding(joined, image.data(), n, n) != 0) return fail("padding face welded to a real face should stay");

  Mesh separate = triangle(0.02f, 0.02f, 0.05f, 0.02f, 0.02f, 0.05f);
  separate.position.insert(separate.position.end(), {2, 0, 0, 3, 0, 0, 2, 1, 0});
  separate.uv.insert(separate.uv.end(), {0.45f, 0.45f, 0.55f, 0.45f, 0.45f, 0.55f});
  separate.indices = {0, 1, 2, 3, 4, 5};
  if (trimEmptyPadding(separate, image.data(), n, n) != 1 || meshTriangles(separate) != 1) return fail("disconnected padding should drop");

  std::vector<uint8_t> flat(32 * 32 * 4, 255);
  fill(flat, 32, 32, 0, 0, 32, 32, 180, 180, 180, 255);
  Mesh sheet = triangle(0.2f, 0.2f, 0.8f, 0.2f, 0.2f, 0.8f);
  if (trimEmptyPadding(sheet, flat.data(), 32, 32) != 0) return fail("a fully flat texture must not wipe the model");

  std::vector<uint8_t> cut(48 * 48 * 4, 255);
  fill(cut, 48, 48, 0, 0, 48, 48, 0, 0, 0, 0);
  for (int y = 16; y < 32; y += 1) {
    for (int x = 16; x < 32; x += 1) {
      uint8_t* p = cut.data() + (static_cast<size_t>(y) * 48 + x) * 4;
      p[0] = static_cast<uint8_t>(40 + (x * 13) % 90);
      p[1] = static_cast<uint8_t>(30 + (y * 9) % 80);
      p[2] = static_cast<uint8_t>(20 + ((x + y) * 7) % 70);
      p[3] = 255;
    }
  }
  Mesh hole = triangle(0.02f, 0.02f, 0.06f, 0.02f, 0.02f, 0.06f);
  hole.position.insert(hole.position.end(), {2, 0, 0, 3, 0, 0, 2, 1, 0});
  hole.uv.insert(hole.uv.end(), {0.4f, 0.4f, 0.55f, 0.4f, 0.4f, 0.55f});
  hole.indices = {0, 1, 2, 3, 4, 5};
  if (trimEmptyPadding(hole, cut.data(), 48, 48) != 1 || meshTriangles(hole) != 1) return fail("transparent border padding should drop");

  Mesh bare = triangle(0.02f, 0.02f, 0.05f, 0.02f, 0.02f, 0.05f);
  bare.hasUv = false;
  if (trimEmptyPadding(bare, image.data(), n, n) != 0) return fail("untextured mesh should stay");

  std::vector<uint8_t> grain(64 * 64 * 4, 255);
  for (int i = 0; i < 64 * 64; i += 1) {
    uint8_t* p = grain.data() + static_cast<size_t>(i) * 4;
    p[0] = static_cast<uint8_t>(90 + (i * 17) % 50);
    p[1] = static_cast<uint8_t>(80 + (i * 9) % 40);
    p[2] = static_cast<uint8_t>(70 + (i * 5) % 30);
    p[3] = 255;
  }
  Mesh photo = triangle(0.1f, 0.1f, 0.9f, 0.15f, 0.2f, 0.9f);
  if (trimEmptyPadding(photo, grain.data(), 64, 64) != 0) return fail("a textured photo must stay");

  std::cout << "ok\n";
  return 0;
}
