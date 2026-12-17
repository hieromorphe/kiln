#include "sample.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <map>
#include <utility>

namespace {

float hash01(int n) {
  n = (n << 13) ^ n;
  return static_cast<float>((n * (n * n * 15731 + 789221) + 1376312589) & 0x7fffffff) / 2147483647.f;
}

float noise3(float x, float y, float z) {
  const int ix = static_cast<int>(std::floor(x));
  const int iy = static_cast<int>(std::floor(y));
  const int iz = static_cast<int>(std::floor(z));
  const int key = ix * 374761393 + iy * 668265263 + iz * 1274126177;
  return hash01(key);
}

void tint(Mesh& mesh, uint8_t r, uint8_t g, uint8_t b) {
  const size_t count = mesh.position.size() / 3;
  mesh.color.resize(count * 4);
  mesh.hasColor = true;
  for (size_t i = 0; i < count; i += 1) {
    const float n = noise3(mesh.position[i * 3] * 2.f, mesh.position[i * 3 + 1] * 2.f, mesh.position[i * 3 + 2] * 2.f);
    const float lift = (n - 0.5f) * 0.18f;
    auto channel = [&](uint8_t value) {
      const int next = static_cast<int>(value + lift * 255.f);
      return static_cast<uint8_t>(std::max(0, std::min(255, next)));
    };
    mesh.color[i * 4] = channel(r);
    mesh.color[i * 4 + 1] = channel(g);
    mesh.color[i * 4 + 2] = channel(b);
    mesh.color[i * 4 + 3] = 255;
  }
}

void sit(Mesh& mesh, float x, float y, float z) {
  float minY = 1e30f;
  for (size_t i = 1; i < mesh.position.size(); i += 3) minY = std::min(minY, mesh.position[i]);
  if (!(minY < 1e20f)) minY = 0;
  for (size_t i = 0; i + 2 < mesh.position.size(); i += 3) {
    mesh.position[i] += x;
    mesh.position[i + 1] += y - minY;
    mesh.position[i + 2] += z;
  }
}

void addTri(Mesh& mesh, int a, int b, int c) { mesh.indices.insert(mesh.indices.end(), {static_cast<uint32_t>(a), static_cast<uint32_t>(b), static_cast<uint32_t>(c)}); }

void rock(Mesh& mesh) {
  const float t = (1.f + std::sqrt(5.f)) * 0.5f;
  const float seed[12][3] = {{-1, t, 0}, {1, t, 0}, {-1, -t, 0}, {1, -t, 0}, {0, -1, t}, {0, 1, t}, {0, -1, -t}, {0, 1, -t}, {t, 0, -1}, {t, 0, 1}, {-t, 0, -1}, {-t, 0, 1}};
  for (const auto& vertex : seed) {
    const float len = std::sqrt(vertex[0] * vertex[0] + vertex[1] * vertex[1] + vertex[2] * vertex[2]);
    mesh.position.insert(mesh.position.end(), {vertex[0] / len, vertex[1] / len, vertex[2] / len});
  }
  const int faces[20][3] = {{0, 11, 5}, {0, 5, 1}, {0, 1, 7}, {0, 7, 10}, {0, 10, 11}, {1, 5, 9}, {5, 11, 4}, {11, 10, 2}, {10, 7, 6}, {7, 1, 8},
                             {3, 9, 4}, {3, 4, 2}, {3, 2, 6}, {3, 6, 8}, {3, 8, 9}, {4, 9, 5}, {2, 4, 11}, {6, 2, 10}, {8, 6, 7}, {9, 8, 1}};
  std::vector<int> tris;
  for (const auto& face : faces) {
    tris.push_back(face[0]);
    tris.push_back(face[1]);
    tris.push_back(face[2]);
  }
  for (int pass = 0; pass < 2; pass += 1) {
    std::map<std::pair<int, int>, int> mids;
    std::vector<int> next;
    auto mid = [&](int a, int b) {
      const std::pair<int, int> key = std::minmax(a, b);
      const auto found = mids.find(key);
      if (found != mids.end()) return found->second;
      const float* pa = &mesh.position[static_cast<size_t>(a) * 3];
      const float* pb = &mesh.position[static_cast<size_t>(b) * 3];
      float x = pa[0] + pb[0];
      float y = pa[1] + pb[1];
      float z = pa[2] + pb[2];
      const float len = std::sqrt(x * x + y * y + z * z);
      const int index = static_cast<int>(mesh.position.size() / 3);
      mesh.position.insert(mesh.position.end(), {x / len, y / len, z / len});
      mids.emplace(key, index);
      return index;
    };
    for (size_t i = 0; i + 2 < tris.size(); i += 3) {
      const int a = tris[i];
      const int b = tris[i + 1];
      const int c = tris[i + 2];
      const int ab = mid(a, b);
      const int bc = mid(b, c);
      const int ca = mid(c, a);
      const int fan[12] = {a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca};
      next.insert(next.end(), fan, fan + 12);
    }
    tris.swap(next);
  }
  for (size_t i = 0; i + 2 < mesh.position.size(); i += 3) {
    float x = mesh.position[i];
    float y = mesh.position[i + 1];
    float z = mesh.position[i + 2];
    const float len = std::sqrt(x * x + y * y + z * z);
    if (len < 1e-6f) continue;
    const float n = noise3(x * 1.7f, y * 1.7f, z * 1.7f) * 0.65f + noise3(x * 3.4f, y * 3.4f, z * 3.4f) * 0.35f;
    const float radius = (len + (n - 0.45f) * 0.28f) / len * 0.68f;
    mesh.position[i] = x * radius;
    mesh.position[i + 1] = y * radius;
    mesh.position[i + 2] = z * radius;
  }
  for (size_t i = 0; i + 2 < tris.size(); i += 3) addTri(mesh, tris[i], tris[i + 1], tris[i + 2]);
  tint(mesh, 217, 207, 194);
  sit(mesh, -1.7f, 0, 0.15f);
}

void face(Mesh& mesh, float x0, float y0, float z0, float x1, float y1, float z1, float x2, float y2, float z2, float x3, float y3, float z3) {
  const int base = static_cast<int>(mesh.position.size() / 3);
  mesh.position.insert(mesh.position.end(), {x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3});
  addTri(mesh, base, base + 1, base + 2);
  addTri(mesh, base, base + 2, base + 3);
}

void block(Mesh& mesh) {
  const float hx = 0.575f;
  const float hy = 0.36f;
  const float hz = 0.42f;
  face(mesh, -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz);
  face(mesh, hx, -hy, -hz, -hx, -hy, -hz, -hx, hy, -hz, hx, hy, -hz);
  face(mesh, -hx, hy, hz, hx, hy, hz, hx, hy, -hz, -hx, hy, -hz);
  face(mesh, -hx, -hy, -hz, hx, -hy, -hz, hx, -hy, hz, -hx, -hy, hz);
  face(mesh, hx, -hy, hz, hx, -hy, -hz, hx, hy, -hz, hx, hy, hz);
  face(mesh, -hx, -hy, -hz, -hx, -hy, hz, -hx, hy, hz, -hx, hy, -hz);
  for (size_t i = 0; i + 2 < mesh.position.size(); i += 3) {
    const float n = noise3(mesh.position[i] * 3.f, mesh.position[i + 1] * 3.f, mesh.position[i + 2] * 3.f);
    const float push = (n - 0.5f) * 0.06f;
    mesh.position[i] += mesh.position[i] * push;
    mesh.position[i + 1] += mesh.position[i + 1] * push;
    mesh.position[i + 2] += mesh.position[i + 2] * push;
  }
  tint(mesh, 183, 198, 209);
  sit(mesh, 1.45f, 0, 0.35f);
}

void vessel(Mesh& mesh) {
  const int sides = 28;
  const float y0 = -0.525f;
  const float y1 = 0.525f;
  for (int i = 0; i < sides; i += 1) {
    const float a0 = 6.2831853f * static_cast<float>(i) / sides;
    const float a1 = 6.2831853f * static_cast<float>(i + 1) / sides;
    const int base = static_cast<int>(mesh.position.size() / 3);
    const float r0 = 0.42f;
    const float r1 = 0.28f;
    mesh.position.insert(mesh.position.end(), {std::cos(a0) * r0, y0, std::sin(a0) * r0, std::cos(a1) * r0, y0, std::sin(a1) * r0, std::cos(a1) * r1, y1, std::sin(a1) * r1,
                                                std::cos(a0) * r1, y1, std::sin(a0) * r1});
    addTri(mesh, base, base + 1, base + 2);
    addTri(mesh, base, base + 2, base + 3);
  }
  for (size_t i = 0; i + 2 < mesh.position.size(); i += 3) {
    const float n = noise3(mesh.position[i] * 4.f, mesh.position[i + 1] * 4.f, mesh.position[i + 2] * 4.f);
    const float push = 1.f + (n - 0.5f) * 0.08f;
    mesh.position[i] *= push;
    mesh.position[i + 2] *= push;
  }
  tint(mesh, 224, 192, 154);
  sit(mesh, 0.15f, 0, -1.35f);
}

void seal(Mesh& mesh, const std::string& name) {
  finishMesh(mesh, meshTriangles(mesh), false);
  mesh.note.clear();
  mesh.textureName.clear();
  mesh.ok = true;
  (void)name;
}

}  // namespace

void makeSampleMeshes(std::vector<Mesh>& meshes, std::vector<std::string>& names, bool single) {
  Mesh limestone;
  rock(limestone);
  seal(limestone, "Limestone fragment");
  meshes.push_back(std::move(limestone));
  names.emplace_back("Limestone fragment");
  if (single) return;
  Mesh cut;
  block(cut);
  seal(cut, "Cut block");
  meshes.push_back(std::move(cut));
  names.emplace_back("Cut block");
  Mesh shard;
  vessel(shard);
  seal(shard, "Vessel shard");
  meshes.push_back(std::move(shard));
  names.emplace_back("Vessel shard");
}
