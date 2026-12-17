#include "mesh.hpp"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>

namespace {

std::string restOf(const std::string& line, size_t from) {
  size_t i = from;
  while (i < line.size() && (line[i] == ' ' || line[i] == '\t')) i += 1;
  size_t end = line.size();
  while (end > i && (line[end - 1] == '\r' || line[end - 1] == ' ' || line[end - 1] == '\t')) end -= 1;
  return line.substr(i, end - i);
}

std::string directoryOf(const std::string& path) {
  const auto slash = path.find_last_of("/\\");
  return slash == std::string::npos ? std::string() : path.substr(0, slash + 1);
}

std::string mapName(const std::string& line) {
  const auto body = restOf(line, 6);
  if (body.empty()) return {};
  if (body[0] != '-') return body;
  const auto space = body.find_last_of(" \t");
  return space == std::string::npos ? body : body.substr(space + 1);
}

bool parseCorner(const std::string& token, int& v, int& vt) {
  v = vt = 0;
  if (token.empty()) return false;
  char* end = nullptr;
  v = static_cast<int>(std::strtol(token.c_str(), &end, 10));
  if (end == token.c_str()) return false;
  if (*end == '/') {
    end += 1;
    if (*end != '/' && *end != '\0') vt = static_cast<int>(std::strtol(end, &end, 10));
  }
  return v != 0;
}

int resolveIndex(int index, int count) {
  if (index > 0) return index - 1;
  if (index < 0) return count + index;
  return -1;
}

uint64_t countFace(const std::string& line) {
  int corners = 0;
  std::stringstream stream(line);
  std::string token;
  stream >> token;
  while (stream >> token) corners += 1;
  return corners >= 3 ? static_cast<uint64_t>(corners - 2) : 0;
}

}  // namespace

bool loadObjFile(const std::string& path, Mesh& out) {
  std::ifstream file(path);
  if (!file) {
    out.error = "Could not open the OBJ.";
    return false;
  }
  std::vector<float> vertices;
  std::vector<float> uvs;
  vertices.reserve(1 << 20);
  float minX = 1e30f, minY = 1e30f, minZ = 1e30f, maxX = -1e30f, maxY = -1e30f, maxZ = -1e30f;
  std::string mtllib;
  uint64_t source = 0;
  std::string line;
  while (std::getline(file, line)) {
    if (line.size() < 2) continue;
    if (line[0] == 'v' && line[1] == ' ') {
      float x = 0, y = 0, z = 0;
      if (std::sscanf(line.c_str() + 2, "%f %f %f", &x, &y, &z) != 3) continue;
      vertices.insert(vertices.end(), {x, y, z});
      minX = std::min(minX, x);
      minY = std::min(minY, y);
      minZ = std::min(minZ, z);
      maxX = std::max(maxX, x);
      maxY = std::max(maxY, y);
      maxZ = std::max(maxZ, z);
    } else if (line[0] == 'v' && line[1] == 't' && (line.size() < 3 || line[2] == ' ')) {
      float u = 0, v = 0;
      if (std::sscanf(line.c_str() + 2, "%f %f", &u, &v) == 2) uvs.insert(uvs.end(), {u, v});
    } else if (line[0] == 'f' && line[1] == ' ') {
      source += countFace(line);
    } else if (line.rfind("mtllib", 0) == 0) {
      mtllib = restOf(line, 6);
    }
  }
  if (vertices.size() < 9) {
    out.error = "This OBJ has no vertices.";
    return false;
  }
  const float span = std::max(std::max(std::fabs(minX), std::fabs(maxX)), std::max(std::max(std::fabs(minY), std::fabs(maxY)), std::max(std::fabs(minZ), std::fabs(maxZ))));
  const bool shifted = span > 2000.f;
  const float sx = shifted ? (minX + maxX) * 0.5f : 0.f;
  const float sy = shifted ? (minY + maxY) * 0.5f : 0.f;
  const float sz = shifted ? (minZ + maxZ) * 0.5f : 0.f;
  if (shifted) {
    for (size_t i = 0; i + 2 < vertices.size(); i += 3) {
      vertices[i] -= sx;
      vertices[i + 1] -= sy;
      vertices[i + 2] -= sz;
    }
    minX -= sx;
    maxX -= sx;
    minY -= sy;
    maxY -= sy;
    minZ -= sz;
    maxZ -= sz;
  }
  if (!mtllib.empty()) {
    std::ifstream mtl(directoryOf(path) + mtllib);
    std::string mline;
    while (std::getline(mtl, mline)) {
      if (mline.rfind("map_Kd", 0) == 0) {
        out.textureName = mapName(mline);
        break;
      }
    }
  }
  const bool quantize = source > kPhoneTriangles;
  const float cell = quantize ? weldCell(minX, minY, minZ, maxX, maxY, maxZ, source, kPhoneTriangles) : 1.f;
  Weld weld(out, quantize, cell);
  const int vcount = static_cast<int>(vertices.size() / 3);
  const int tcount = static_cast<int>(uvs.size() / 2);
  file.clear();
  file.seekg(0);
  while (std::getline(file, line)) {
    if (line.size() < 3 || line[0] != 'f' || line[1] != ' ') continue;
    std::stringstream stream(line);
    std::string token;
    stream >> token;
    std::vector<std::pair<int, int>> corners;
    while (stream >> token) {
      int v = 0, vt = 0;
      if (!parseCorner(token, v, vt)) continue;
      const int vi = resolveIndex(v, vcount);
      const int ti = vt == 0 ? -1 : resolveIndex(vt, tcount);
      if (vi < 0 || vi >= vcount) continue;
      corners.emplace_back(vi, ti);
    }
    if (corners.size() < 3) continue;
    auto add = [&](const std::pair<int, int>& corner) {
      const float x = vertices[static_cast<size_t>(corner.first) * 3];
      const float y = vertices[static_cast<size_t>(corner.first) * 3 + 1];
      const float z = vertices[static_cast<size_t>(corner.first) * 3 + 2];
      float u = 0, v = 0;
      if (corner.second >= 0 && corner.second < tcount) {
        u = uvs[static_cast<size_t>(corner.second) * 2];
        v = uvs[static_cast<size_t>(corner.second) * 2 + 1];
        weld.hasUv = true;
      }
      const uint64_t id = (static_cast<uint64_t>(static_cast<uint32_t>(corner.first)) << 32) | static_cast<uint32_t>(corner.second + 1);
      return weld.add(id, x, y, z, u, v, 255, 255, 255);
    };
    const uint32_t a = add(corners[0]);
    for (size_t i = 1; i + 1 < corners.size(); i += 1) weld.triangle(a, add(corners[i]), add(corners[i + 1]));
  }
  out.hasUv = tcount > 0;
  out.hasColor = false;
  if (!out.hasUv) out.uv.clear();
  out.color.clear();
  finishMesh(out, source, shifted);
  return out.ok;
}
