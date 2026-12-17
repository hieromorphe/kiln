#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

struct Mesh {
  std::vector<float> position;
  std::vector<float> normal;
  std::vector<float> uv;
  std::vector<uint8_t> color;
  std::vector<uint32_t> indices;
  std::string textureName;
  std::vector<uint8_t> textureBytes;
  std::string textureMime;
  std::string note;
  std::string error;
  bool ok = false;
  bool hasUv = false;
  bool hasColor = false;
  bool points = false;
  float minX = 0, minY = 0, minZ = 0, maxX = 0, maxY = 0, maxZ = 0;
};

constexpr uint32_t kPhoneTriangles = 4000000;

inline uint32_t meshTriangles(const Mesh& mesh) { return static_cast<uint32_t>(mesh.indices.size() / 3); }

struct Weld {
  explicit Weld(Mesh& mesh, bool quantize, float cell);
  uint32_t add(uint64_t exact, float x, float y, float z, float u, float v, uint8_t r, uint8_t g, uint8_t b);
  bool triangle(uint32_t a, uint32_t b, uint32_t c);

  Mesh* mesh = nullptr;
  bool quantize = false;
  float cell = 1;
  bool hasUv = false;
  bool hasColor = false;
  std::unordered_map<uint64_t, uint32_t> exact;
  struct Cell {
    int x, y, z, u, v;
    bool operator==(const Cell& o) const { return x == o.x && y == o.y && z == o.z && u == o.u && v == o.v; }
  };
  struct CellHash {
    size_t operator()(const Cell& c) const {
      uint64_t h = static_cast<uint32_t>(c.x);
      h = h * 1315423911u + static_cast<uint32_t>(c.y);
      h = h * 1315423911u + static_cast<uint32_t>(c.z);
      h = h * 1315423911u + static_cast<uint32_t>(c.u);
      h = h * 1315423911u + static_cast<uint32_t>(c.v);
      return static_cast<size_t>(h);
    }
  };
  std::unordered_map<Cell, uint32_t, CellHash> cells;
};

bool loadModelFile(const std::string& path, Mesh& out);
bool writeGlbFile(const Mesh& mesh, const std::string& path, const std::vector<uint8_t>* image, const std::string& mime);

struct ScenePiece {
  const Mesh* mesh = nullptr;
  float x = 0;
  float y = 0;
  float z = 0;
  float yaw = 0;
  float pitch = 0;
  float roll = 0;
  float scale = 1;
  const std::vector<uint8_t>* image = nullptr;
  std::string mime;
  std::string name;
};

bool writeSceneGlb(const std::vector<ScenePiece>& pieces, const std::string& path, bool meshopt = false, int* compressed = nullptr);
bool writeSceneGltf(const std::vector<ScenePiece>& pieces, const std::string& directory, const std::string& stem);
bool writeSceneObj(const std::vector<ScenePiece>& pieces, const std::string& directory, const std::string& stem);
bool encodePng(const uint8_t* rgbaBottomUp, int width, int height, std::vector<uint8_t>& png);
void downscaleRgba(const uint8_t* src, int sw, int sh, int limit, std::vector<uint8_t>& dst, int& dw, int& dh);
void thinTriangles(Mesh& mesh, int budget);
void thinPoints(Mesh& mesh, int budget);
void compactMesh(Mesh& mesh);
void computeNormals(Mesh& mesh);
void finishMesh(Mesh& mesh, uint64_t sourceTriangles, bool shifted);
float weldCell(float minX, float minY, float minZ, float maxX, float maxY, float maxZ, uint64_t faces, uint32_t target);
