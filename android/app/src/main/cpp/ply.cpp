#include "mesh.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

namespace {

enum class Kind { ascii, binary };

struct Prop {
  std::string name;
  int size = 4;
  bool list = false;
  int countSize = 1;
  int itemSize = 4;
};

struct Element {
  std::string name;
  int count = 0;
  std::vector<Prop> props;
  int stride = 0;
};

int typeSize(const std::string& type) {
  if (type == "char" || type == "int8" || type == "uchar" || type == "uint8") return 1;
  if (type == "short" || type == "int16" || type == "ushort" || type == "uint16") return 2;
  if (type == "int" || type == "int32" || type == "uint" || type == "uint32" || type == "float" || type == "float32") return 4;
  if (type == "double" || type == "float64") return 8;
  return 4;
}

bool readExact(std::istream& in, void* dst, size_t n) {
  in.read(static_cast<char*>(dst), static_cast<std::streamsize>(n));
  return static_cast<bool>(in);
}

double readScalar(std::istream& in, int size, bool floating) {
  if (size == 1) {
    uint8_t v = 0;
    readExact(in, &v, 1);
    return v;
  }
  if (size == 2) {
    uint16_t v = 0;
    readExact(in, &v, 2);
    return v;
  }
  if (size == 8) {
    double v = 0;
    readExact(in, &v, 8);
    return v;
  }
  if (floating) {
    float v = 0;
    readExact(in, &v, 4);
    return v;
  }
  int32_t v = 0;
  readExact(in, &v, 4);
  return v;
}

}  // namespace

bool loadPlyFile(const std::string& path, Mesh& out) {
  std::ifstream file(path, std::ios::binary);
  if (!file) {
    out.error = "Could not open the PLY.";
    return false;
  }
  std::string magic;
  std::getline(file, magic);
  if (magic.rfind("ply", 0) != 0) {
    out.error = "This is not a PLY file.";
    return false;
  }
  Kind kind = Kind::ascii;
  std::vector<Element> elements;
  std::string line;
  while (std::getline(file, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line == "end_header") break;
    std::stringstream stream(line);
    std::string word;
    stream >> word;
    if (word == "format") {
      std::string format;
      stream >> format;
      if (format == "ascii") kind = Kind::ascii;
      else if (format == "binary_little_endian") kind = Kind::binary;
      else {
        out.error = "Only ASCII and little-endian binary PLY files can be read.";
        return false;
      }
    } else if (word == "element") {
      Element element;
      stream >> element.name >> element.count;
      elements.push_back(element);
    } else if (word == "property" && !elements.empty()) {
      std::string type;
      stream >> type;
      Prop prop;
      if (type == "list") {
        std::string countType, itemType;
        stream >> countType >> itemType >> prop.name;
        prop.list = true;
        prop.countSize = typeSize(countType);
        prop.itemSize = typeSize(itemType);
      } else {
        stream >> prop.name;
        prop.size = typeSize(type);
        prop.itemSize = prop.size;
      }
      elements.back().props.push_back(prop);
      if (!prop.list) elements.back().stride += prop.size;
    }
  }
  Element* vertex = nullptr;
  Element* face = nullptr;
  for (auto& element : elements) {
    if (element.name == "vertex") vertex = &element;
    if (element.name == "face" || element.name == "triangle") face = &element;
  }
  if (!vertex || vertex->count <= 0) {
    out.error = "This PLY has no vertices.";
    return false;
  }
  const bool cloud = !face || face->count <= 0;
  if (!cloud && vertex->count > 25000000) {
    out.error = "This PLY has too many vertices for the phone.";
    return false;
  }
  if (cloud && vertex->count > 40000000) {
    out.error = "This point cloud has too many points for the phone.";
    return false;
  }

  int ox = -1, oy = -1, oz = -1, oR = -1, oG = -1, oB = -1, offset = 0;
  bool colorFloat = false;
  for (const auto& prop : vertex->props) {
    if (prop.list) continue;
    if (prop.name == "x") ox = offset;
    else if (prop.name == "y") oy = offset;
    else if (prop.name == "z") oz = offset;
    else if (prop.name == "red" || prop.name == "r" || prop.name == "diffuse_red") {
      oR = offset;
      colorFloat = prop.size >= 4;
    } else if (prop.name == "green" || prop.name == "g" || prop.name == "diffuse_green") oG = offset;
    else if (prop.name == "blue" || prop.name == "b" || prop.name == "diffuse_blue") oB = offset;
    offset += prop.size;
  }
  if (ox < 0 || oy < 0 || oz < 0) {
    out.error = "This PLY has no x y z positions.";
    return false;
  }

  const int step = cloud && vertex->count > 4000000 ? (vertex->count + 3999999) / 4000000 : 1;
  const int kept = cloud ? (vertex->count + step - 1) / step : vertex->count;
  int stored = 0;
  std::vector<float> vertices(static_cast<size_t>(kept) * 3);
  std::vector<uint8_t> colors;
  const bool hasColor = oR >= 0 && oG >= 0 && oB >= 0;
  if (hasColor) colors.resize(static_cast<size_t>(kept) * 3);
  float minX = 1e30f, minY = 1e30f, minZ = 1e30f, maxX = -1e30f, maxY = -1e30f, maxZ = -1e30f;
  std::vector<char> row(static_cast<size_t>(std::max(vertex->stride, 12)));
  for (int i = 0; i < vertex->count; i += 1) {
    float x = 0, y = 0, z = 0;
    uint8_t r = 255, g = 255, b = 255;
    if (kind == Kind::ascii) {
      if (!std::getline(file, line)) break;
      std::stringstream stream(line);
      std::vector<double> values;
      double value = 0;
      while (stream >> value) values.push_back(value);
      auto at = [&](int byteOff) -> double {
        int index = 0;
        int cursor = 0;
        for (const auto& prop : vertex->props) {
          if (prop.list) continue;
          if (cursor == byteOff) return index < static_cast<int>(values.size()) ? values[static_cast<size_t>(index)] : 0;
          cursor += prop.size;
          index += 1;
        }
        return 0;
      };
      x = static_cast<float>(at(ox));
      y = static_cast<float>(at(oy));
      z = static_cast<float>(at(oz));
      if (hasColor) {
        auto channel = [&](int off) {
          const double sample = at(off);
          return static_cast<uint8_t>(colorFloat ? std::clamp(sample, 0.0, 1.0) * 255.0 : sample);
        };
        r = channel(oR);
        g = channel(oG);
        b = channel(oB);
      }
    } else {
      if (!readExact(file, row.data(), static_cast<size_t>(vertex->stride))) break;
      auto scalar = [&](int off) {
        const int size = off + 8 <= vertex->stride ? 0 : 0;
        (void)size;
        const char* p = row.data() + off;
        int propSize = 4;
        for (const auto& prop : vertex->props) {
          if (prop.list) continue;
          int cursor = 0;
          for (const auto& previous : vertex->props) {
            if (previous.list) continue;
            if (cursor == off) {
              propSize = previous.size;
              break;
            }
            cursor += previous.size;
          }
          break;
        }
        if (propSize == 8) return static_cast<float>(*reinterpret_cast<const double*>(p));
        if (propSize == 1) return static_cast<float>(*reinterpret_cast<const uint8_t*>(p));
        return *reinterpret_cast<const float*>(p);
      };
      // Positions are floats or doubles. Re-read with the property size.
      auto sized = [&](int off) -> float {
        int cursor = 0;
        for (const auto& prop : vertex->props) {
          if (prop.list) continue;
          if (cursor == off) {
            const char* p = row.data() + off;
            if (prop.size == 8) return static_cast<float>(*reinterpret_cast<const double*>(p));
            if (prop.size == 4) return *reinterpret_cast<const float*>(p);
            return static_cast<float>(*reinterpret_cast<const uint8_t*>(p));
          }
          cursor += prop.size;
        }
        return 0;
      };
      x = sized(ox);
      y = sized(oy);
      z = sized(oz);
      if (hasColor) {
        auto channel = [&](int off) -> uint8_t {
          int cursor = 0;
          for (const auto& prop : vertex->props) {
            if (prop.list) continue;
            if (cursor == off) {
              const char* p = row.data() + off;
              if (prop.size == 4) return static_cast<uint8_t>(std::clamp(*reinterpret_cast<const float*>(p), 0.f, 1.f) * 255.f);
              if (prop.size == 8) return static_cast<uint8_t>(std::clamp(*reinterpret_cast<const double*>(p), 0.0, 1.0) * 255.0);
              return *reinterpret_cast<const uint8_t*>(p);
            }
            cursor += prop.size;
          }
          return 255;
        };
        r = channel(oR);
        g = channel(oG);
        b = channel(oB);
      }
      (void)scalar;
    }
    const bool keep = !cloud || (i % step) == 0;
    if (keep && (cloud ? stored : i) < kept) {
      const int slot = cloud ? stored : i;
      vertices[static_cast<size_t>(slot) * 3] = x;
      vertices[static_cast<size_t>(slot) * 3 + 1] = y;
      vertices[static_cast<size_t>(slot) * 3 + 2] = z;
      if (hasColor) {
        colors[static_cast<size_t>(slot) * 3] = r;
        colors[static_cast<size_t>(slot) * 3 + 1] = g;
        colors[static_cast<size_t>(slot) * 3 + 2] = b;
      }
      if (cloud) stored += 1;
    }
    minX = std::min(minX, x);
    minY = std::min(minY, y);
    minZ = std::min(minZ, z);
    maxX = std::max(maxX, x);
    maxY = std::max(maxY, y);
    maxZ = std::max(maxZ, z);
  }

  if (cloud) {
    if (stored <= 0) {
      out.error = "This PLY has no points.";
      return false;
    }
    vertices.resize(static_cast<size_t>(stored) * 3);
    if (hasColor) colors.resize(static_cast<size_t>(stored) * 3);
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
  if (cloud) {
    out.position = std::move(vertices);
    out.points = true;
    out.normal.assign(out.position.size(), 0.f);
    for (size_t n = 1; n < out.normal.size(); n += 3) out.normal[n] = 1.f;
    out.minX = minX;
    out.maxX = maxX;
    out.minY = minY;
    out.maxY = maxY;
    out.minZ = minZ;
    out.maxZ = maxZ;
    if (hasColor) {
      out.hasColor = true;
      out.color.resize(static_cast<size_t>(stored) * 4);
      for (int n = 0; n < stored; n += 1) {
        out.color[static_cast<size_t>(n) * 4] = colors[static_cast<size_t>(n) * 3];
        out.color[static_cast<size_t>(n) * 4 + 1] = colors[static_cast<size_t>(n) * 3 + 1];
        out.color[static_cast<size_t>(n) * 4 + 2] = colors[static_cast<size_t>(n) * 3 + 2];
        out.color[static_cast<size_t>(n) * 4 + 3] = 255;
      }
    }
    out.ok = true;
    std::ostringstream note;
    if (stored < vertex->count) note << "Point cloud. Drawing " << stored << " of " << vertex->count << " points.";
    else note << "Point cloud, " << stored << " points.";
    note << " It stays in the scene with any mesh.";
    if (shifted) note << " Coordinates sat far from the origin and were shifted so the scan stays sharp.";
    out.note = note.str();
    return true;
  }
  bool passedVertex = false;
  for (auto& element : elements) {
    if (&element == vertex) {
      passedVertex = true;
      continue;
    }
    if (&element == face) break;
    if (!passedVertex) continue;
    if (kind == Kind::ascii) {
      for (int i = 0; i < element.count; i += 1) std::getline(file, line);
    } else if (element.stride > 0) {
      file.seekg(static_cast<std::streamoff>(element.stride) * element.count, std::ios::cur);
    }
  }

  const Prop* list = nullptr;
  for (const auto& prop : face->props) {
    if (prop.list) {
      list = &prop;
      break;
    }
  }
  if (!list) {
    out.error = "This PLY has no face index list.";
    return false;
  }
  const uint64_t source = static_cast<uint64_t>(face->count);
  const bool quantize = source > kPhoneTriangles;
  const float cell = quantize ? weldCell(minX, minY, minZ, maxX, maxY, maxZ, source, kPhoneTriangles) : 1.f;
  Weld weld(out, quantize, cell);
  const int vcount = vertex->count;
  for (int i = 0; i < face->count; i += 1) {
    std::vector<int> idx;
    if (kind == Kind::ascii) {
      if (!std::getline(file, line)) break;
      std::stringstream stream(line);
      int count = 0;
      stream >> count;
      for (int c = 0; c < count; c += 1) {
        int value = 0;
        stream >> value;
        idx.push_back(value);
      }
    } else {
      const double countValue = readScalar(file, list->countSize, false);
      const int count = static_cast<int>(countValue);
      idx.reserve(static_cast<size_t>(std::max(count, 0)));
      for (int c = 0; c < count; c += 1) idx.push_back(static_cast<int>(readScalar(file, list->itemSize, false)));
    }
    if (idx.size() < 3) continue;
    auto add = [&](int index) -> uint32_t {
      if (index < 0 || index >= vcount) return UINT32_MAX;
      const float x = vertices[static_cast<size_t>(index) * 3];
      const float y = vertices[static_cast<size_t>(index) * 3 + 1];
      const float z = vertices[static_cast<size_t>(index) * 3 + 2];
      uint8_t r = 255, g = 255, b = 255;
      if (hasColor) {
        r = colors[static_cast<size_t>(index) * 3];
        g = colors[static_cast<size_t>(index) * 3 + 1];
        b = colors[static_cast<size_t>(index) * 3 + 2];
      }
      return weld.add(static_cast<uint64_t>(index), x, y, z, 0, 0, r, g, b);
    };
    const uint32_t a = add(idx[0]);
    for (size_t c = 1; c + 1 < idx.size(); c += 1) weld.triangle(a, add(idx[c]), add(idx[c + 1]));
  }
  out.hasUv = false;
  out.hasColor = hasColor;
  out.uv.clear();
  if (!hasColor) out.color.clear();
  finishMesh(out, source, shifted);
  return out.ok;
}
