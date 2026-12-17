#include "mesh.hpp"

extern "C" {
typedef unsigned long uLong;
typedef unsigned long uLongf;
typedef unsigned char Bytef;
int compress2(Bytef* dest, uLongf* destLen, const Bytef* source, uLong sourceLen, int level);
uLong compressBound(uLong sourceLen);
}
#ifndef Z_OK
#define Z_OK 0
#endif

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <sstream>

namespace {

void modelMatrix(const ScenePiece& piece, float* m) {
  const float cy = std::cos(piece.yaw);
  const float sy = std::sin(piece.yaw);
  const float cx = std::cos(piece.pitch);
  const float sx = std::sin(piece.pitch);
  const float cz = std::cos(piece.roll);
  const float sz = std::sin(piece.roll);
  const float s = piece.scale == 0.f ? 1.f : piece.scale;
  const float r00 = cy * cz + sy * sx * sz;
  const float r10 = cx * sz;
  const float r20 = -sy * cz + cy * sx * sz;
  const float r01 = -cy * sz + sy * sx * cz;
  const float r11 = cx * cz;
  const float r21 = sy * sz + cy * sx * cz;
  const float r02 = sy * cx;
  const float r12 = -sx;
  const float r22 = cy * cx;
  m[0] = r00 * s;
  m[1] = r10 * s;
  m[2] = r20 * s;
  m[3] = 0;
  m[4] = r01 * s;
  m[5] = r11 * s;
  m[6] = r21 * s;
  m[7] = 0;
  m[8] = r02 * s;
  m[9] = r12 * s;
  m[10] = r22 * s;
  m[11] = 0;
  m[12] = piece.x;
  m[13] = piece.y;
  m[14] = piece.z;
  m[15] = 1;
}

void transformPoint(const float* m, float x, float y, float z, float& ox, float& oy, float& oz) {
  ox = m[0] * x + m[4] * y + m[8] * z + m[12];
  oy = m[1] * x + m[5] * y + m[9] * z + m[13];
  oz = m[2] * x + m[6] * y + m[10] * z + m[14];
}

void transformNormal(const float* m, float scale, float x, float y, float z, float& ox, float& oy, float& oz) {
  const float inv = scale == 0.f ? 1.f : 1.f / scale;
  ox = (m[0] * x + m[4] * y + m[8] * z) * inv;
  oy = (m[1] * x + m[5] * y + m[9] * z) * inv;
  oz = (m[2] * x + m[6] * y + m[10] * z) * inv;
  const float len = std::sqrt(ox * ox + oy * oy + oz * oz);
  if (len > 1e-8f) {
    ox /= len;
    oy /= len;
    oz /= len;
  }
}

std::string safeStem(std::string stem) {
  if (stem.empty()) stem = "kiln-scene";
  for (char& ch : stem) {
    if (ch == '/' || ch == '\\' || ch == ':' || ch == '*' || ch == '?' || ch == '"' || ch == '<' || ch == '>' || ch == '|') ch = '-';
  }
  return stem;
}

std::string joinPath(const std::string& directory, const std::string& name) {
  if (directory.empty()) return name;
  if (directory.back() == '/') return directory + name;
  return directory + "/" + name;
}

bool writeBytes(const std::string& path, const void* data, size_t size) {
  std::ofstream file(path, std::ios::binary);
  if (!file) return false;
  if (size > 0) file.write(static_cast<const char*>(data), static_cast<std::streamsize>(size));
  return static_cast<bool>(file);
}

uint32_t pngCrc(const uint8_t* data, size_t size) {
  uint32_t crc = 0xffffffffu;
  for (size_t i = 0; i < size; i += 1) {
    crc ^= data[i];
    for (int bit = 0; bit < 8; bit += 1) crc = (crc >> 1) ^ (0xedb88320u & (0u - (crc & 1u)));
  }
  return ~crc;
}

void pngChunk(std::vector<uint8_t>& out, const char* type, const uint8_t* data, size_t size) {
  const uint32_t length = static_cast<uint32_t>(size);
  for (int shift = 24; shift >= 0; shift -= 8) out.push_back(static_cast<uint8_t>((length >> shift) & 255));
  const size_t start = out.size();
  out.insert(out.end(), type, type + 4);
  if (data && size) out.insert(out.end(), data, data + size);
  const uint32_t crc = pngCrc(out.data() + start, out.size() - start);
  for (int shift = 24; shift >= 0; shift -= 8) out.push_back(static_cast<uint8_t>((crc >> shift) & 255));
}

std::string imageExt(const std::string& mime) {
  if (mime.find("jpeg") != std::string::npos || mime.find("jpg") != std::string::npos) return ".jpg";
  if (mime.find("webp") != std::string::npos) return ".webp";
  return ".png";
}

}  // namespace

bool encodePng(const uint8_t* rgbaBottomUp, int width, int height, std::vector<uint8_t>& png) {
  png.clear();
  if (!rgbaBottomUp || width < 1 || height < 1) return false;
  std::vector<uint8_t> raw(static_cast<size_t>(height) * (static_cast<size_t>(width) * 4 + 1));
  for (int y = 0; y < height; y += 1) {
    const int source = height - 1 - y;
    uint8_t* row = raw.data() + static_cast<size_t>(y) * (static_cast<size_t>(width) * 4 + 1);
    row[0] = 0;
    std::copy(rgbaBottomUp + static_cast<size_t>(source) * width * 4, rgbaBottomUp + static_cast<size_t>(source + 1) * width * 4, row + 1);
  }
  uLongf bound = compressBound(static_cast<uLong>(raw.size()));
  std::vector<uint8_t> deflated(bound);
  if (compress2(deflated.data(), &bound, raw.data(), static_cast<uLong>(raw.size()), 6) != Z_OK) return false;
  png = {137, 80, 78, 71, 13, 10, 26, 10};
  uint8_t ihdr[13];
  for (int shift = 24; shift >= 0; shift -= 8) ihdr[(24 - shift) / 8] = static_cast<uint8_t>((static_cast<uint32_t>(width) >> shift) & 255);
  for (int shift = 24; shift >= 0; shift -= 8) ihdr[4 + (24 - shift) / 8] = static_cast<uint8_t>((static_cast<uint32_t>(height) >> shift) & 255);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  pngChunk(png, "IHDR", ihdr, 13);
  pngChunk(png, "IDAT", deflated.data(), bound);
  pngChunk(png, "IEND", nullptr, 0);
  return true;
}

void downscaleRgba(const uint8_t* src, int sw, int sh, int limit, std::vector<uint8_t>& dst, int& dw, int& dh) {
  dw = std::max(sw, 0);
  dh = std::max(sh, 0);
  dst.clear();
  if (!src || sw < 1 || sh < 1) return;
  const int edge = std::max(sw, sh);
  if (limit > 0 && edge > limit) {
    const float scale = static_cast<float>(limit) / static_cast<float>(edge);
    dw = std::max(1, static_cast<int>(std::lround(sw * scale)));
    dh = std::max(1, static_cast<int>(std::lround(sh * scale)));
  }
  dst.resize(static_cast<size_t>(dw) * static_cast<size_t>(dh) * 4);
  if (dw == sw && dh == sh) {
    std::copy(src, src + dst.size(), dst.begin());
    return;
  }
  for (int y = 0; y < dh; y += 1) {
    const float fy = (static_cast<float>(y) + 0.5f) * sh / dh - 0.5f;
    const int y0 = std::clamp(static_cast<int>(std::floor(fy)), 0, sh - 1);
    const int y1 = std::min(sh - 1, y0 + 1);
    const float ty = std::clamp(fy - y0, 0.f, 1.f);
    for (int x = 0; x < dw; x += 1) {
      const float fx = (static_cast<float>(x) + 0.5f) * sw / dw - 0.5f;
      const int x0 = std::clamp(static_cast<int>(std::floor(fx)), 0, sw - 1);
      const int x1 = std::min(sw - 1, x0 + 1);
      const float tx = std::clamp(fx - x0, 0.f, 1.f);
      uint8_t* pixel = dst.data() + (static_cast<size_t>(y) * dw + x) * 4;
      for (int c = 0; c < 4; c += 1) {
        const float v00 = src[(static_cast<size_t>(y0) * sw + x0) * 4 + c];
        const float v10 = src[(static_cast<size_t>(y0) * sw + x1) * 4 + c];
        const float v01 = src[(static_cast<size_t>(y1) * sw + x0) * 4 + c];
        const float v11 = src[(static_cast<size_t>(y1) * sw + x1) * 4 + c];
        const float value = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
        pixel[c] = static_cast<uint8_t>(std::clamp(static_cast<int>(std::lround(value)), 0, 255));
      }
    }
  }
}

void thinTriangles(Mesh& mesh, int budget) {
  if (budget <= 0) return;
  const size_t tris = mesh.indices.size() / 3;
  if (tris <= static_cast<size_t>(budget)) return;
  std::vector<uint32_t> next;
  next.reserve(static_cast<size_t>(budget) * 3);
  const double step = static_cast<double>(tris) / static_cast<double>(budget);
  for (int i = 0; i < budget; i += 1) {
    const size_t tri = static_cast<size_t>(static_cast<double>(i) * step);
    if (tri * 3 + 2 >= mesh.indices.size()) break;
    next.push_back(mesh.indices[tri * 3]);
    next.push_back(mesh.indices[tri * 3 + 1]);
    next.push_back(mesh.indices[tri * 3 + 2]);
  }
  mesh.indices.swap(next);
}

void thinPoints(Mesh& mesh, int budget) {
  if (!mesh.points || budget <= 0) return;
  const size_t count = mesh.position.size() / 3;
  if (count <= static_cast<size_t>(budget)) return;
  const bool useColor = mesh.hasColor && mesh.color.size() == count * 4;
  std::vector<float> position;
  std::vector<uint8_t> color;
  position.reserve(static_cast<size_t>(budget) * 3);
  const double step = static_cast<double>(count) / static_cast<double>(budget);
  for (int i = 0; i < budget; i += 1) {
    const size_t index = static_cast<size_t>(static_cast<double>(i) * step);
    if (index >= count) break;
    position.insert(position.end(), mesh.position.begin() + static_cast<std::ptrdiff_t>(index) * 3, mesh.position.begin() + static_cast<std::ptrdiff_t>(index) * 3 + 3);
    if (useColor) color.insert(color.end(), mesh.color.begin() + static_cast<std::ptrdiff_t>(index) * 4, mesh.color.begin() + static_cast<std::ptrdiff_t>(index) * 4 + 4);
  }
  mesh.position.swap(position);
  mesh.color.swap(color);
  mesh.hasColor = useColor && !mesh.color.empty();
  mesh.normal.assign(mesh.position.size(), 0.f);
  for (size_t i = 1; i < mesh.normal.size(); i += 3) mesh.normal[i] = 1.f;
}

void compactMesh(Mesh& mesh) {
  if (mesh.points) {
    if (mesh.position.size() < 3) return;
    mesh.minX = mesh.maxX = mesh.position[0];
    mesh.minY = mesh.maxY = mesh.position[1];
    mesh.minZ = mesh.maxZ = mesh.position[2];
    for (size_t i = 0; i + 2 < mesh.position.size(); i += 3) {
      mesh.minX = std::min(mesh.minX, mesh.position[i]);
      mesh.maxX = std::max(mesh.maxX, mesh.position[i]);
      mesh.minY = std::min(mesh.minY, mesh.position[i + 1]);
      mesh.maxY = std::max(mesh.maxY, mesh.position[i + 1]);
      mesh.minZ = std::min(mesh.minZ, mesh.position[i + 2]);
      mesh.maxZ = std::max(mesh.maxZ, mesh.position[i + 2]);
    }
    return;
  }
  const size_t verts = mesh.position.size() / 3;
  const bool useUv = mesh.hasUv && mesh.uv.size() == verts * 2;
  const bool useNrm = mesh.normal.size() == verts * 3;
  const bool useCol = mesh.hasColor && mesh.color.size() == verts * 4;
  std::vector<uint32_t> remap(verts, UINT32_MAX);
  std::vector<uint32_t> indices;
  std::vector<float> position;
  std::vector<float> normal;
  std::vector<float> uv;
  std::vector<uint8_t> color;
  indices.reserve(mesh.indices.size());
  for (uint32_t index : mesh.indices) {
    if (index >= verts) continue;
    if (remap[index] == UINT32_MAX) {
      remap[index] = static_cast<uint32_t>(position.size() / 3);
      position.insert(position.end(), mesh.position.begin() + static_cast<std::ptrdiff_t>(index) * 3, mesh.position.begin() + static_cast<std::ptrdiff_t>(index) * 3 + 3);
      if (useNrm) normal.insert(normal.end(), mesh.normal.begin() + static_cast<std::ptrdiff_t>(index) * 3, mesh.normal.begin() + static_cast<std::ptrdiff_t>(index) * 3 + 3);
      if (useUv) uv.insert(uv.end(), mesh.uv.begin() + static_cast<std::ptrdiff_t>(index) * 2, mesh.uv.begin() + static_cast<std::ptrdiff_t>(index) * 2 + 2);
      if (useCol) color.insert(color.end(), mesh.color.begin() + static_cast<std::ptrdiff_t>(index) * 4, mesh.color.begin() + static_cast<std::ptrdiff_t>(index) * 4 + 4);
    }
    indices.push_back(remap[index]);
  }
  mesh.position.swap(position);
  mesh.uv.swap(uv);
  mesh.color.swap(color);
  mesh.indices.swap(indices);
  mesh.hasUv = useUv && !mesh.uv.empty();
  mesh.hasColor = useCol && !mesh.color.empty();
  if (useNrm) mesh.normal.swap(normal);
  else computeNormals(mesh);
  if (mesh.position.empty()) return;
  mesh.minX = mesh.maxX = mesh.position[0];
  mesh.minY = mesh.maxY = mesh.position[1];
  mesh.minZ = mesh.maxZ = mesh.position[2];
  for (size_t i = 0; i + 2 < mesh.position.size(); i += 3) {
    mesh.minX = std::min(mesh.minX, mesh.position[i]);
    mesh.maxX = std::max(mesh.maxX, mesh.position[i]);
    mesh.minY = std::min(mesh.minY, mesh.position[i + 1]);
    mesh.maxY = std::max(mesh.maxY, mesh.position[i + 1]);
    mesh.minZ = std::min(mesh.minZ, mesh.position[i + 2]);
    mesh.maxZ = std::max(mesh.maxZ, mesh.position[i + 2]);
  }
}

bool writeSceneGltf(const std::vector<ScenePiece>& pieces, const std::string& directory, const std::string& stemIn) {
  const std::string stem = safeStem(stemIn);
  const std::string glbPath = joinPath(directory, stem + ".tmp.glb");
  const std::string gltfPath = joinPath(directory, stem + ".gltf");
  const std::string binPath = joinPath(directory, stem + ".bin");
  if (!writeSceneGlb(pieces, glbPath)) {
    std::remove(glbPath.c_str());
    return false;
  }
  std::ifstream file(glbPath, std::ios::binary);
  std::vector<uint8_t> glb((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
  std::remove(glbPath.c_str());
  if (glb.size() < 20) return false;
  auto read32 = [&](size_t offset) {
    return static_cast<uint32_t>(glb[offset]) | (static_cast<uint32_t>(glb[offset + 1]) << 8) | (static_cast<uint32_t>(glb[offset + 2]) << 16) |
           (static_cast<uint32_t>(glb[offset + 3]) << 24);
  };
  if (read32(0) != 0x46546c67u) return false;
  const uint32_t jsonLen = read32(12);
  if (20ull + jsonLen + 8 > glb.size()) return false;
  std::string json(reinterpret_cast<const char*>(glb.data() + 20), jsonLen);
  while (!json.empty() && (json.back() == ' ' || json.back() == '\0')) json.pop_back();
  const std::string key = "\"buffers\":[{\"byteLength\":";
  const auto pos = json.rfind(key);
  const auto end = pos == std::string::npos ? std::string::npos : json.find('}', pos);
  if (end == std::string::npos) return false;
  json.insert(end, ",\"uri\":\"" + stem + ".bin\"");
  const size_t binHeader = 20ull + jsonLen;
  const uint32_t binLen = read32(binHeader);
  if (binHeader + 8ull + binLen > glb.size()) return false;
  return writeBytes(gltfPath, json.data(), json.size()) && writeBytes(binPath, glb.data() + binHeader + 8, binLen);
}

bool writeSceneObj(const std::vector<ScenePiece>& pieces, const std::string& directory, const std::string& stemIn) {
  const std::string stem = safeStem(stemIn);
  std::ostringstream obj;
  std::ostringstream mtl;
  obj.setf(std::ios::fixed);
  obj.precision(6);
  obj << "mtllib " << stem << ".mtl\n";
  mtl.setf(std::ios::fixed);
  mtl.precision(4);
  int vBase = 1;
  int vtBase = 1;
  int vnBase = 1;
  int written = 0;
  int images = 0;
  for (size_t pieceIndex = 0; pieceIndex < pieces.size(); pieceIndex += 1) {
    const ScenePiece& piece = pieces[pieceIndex];
    if (!piece.mesh || !piece.mesh->ok) continue;
    const Mesh& mesh = *piece.mesh;
    if (mesh.points) {
      const size_t verts = mesh.position.size() / 3;
      if (verts == 0) continue;
      const bool useColor = mesh.hasColor && mesh.color.size() == verts * 4;
      float matrix[16];
      modelMatrix(piece, matrix);
      std::string name = piece.name.empty() ? "cloud" : piece.name;
      for (char& ch : name) {
        if (ch == '\n' || ch == '\r' || ch == ' ') ch = '_';
      }
      obj << "o " << name << "\n";
      for (size_t i = 0; i < verts; i += 1) {
        float x, y, z;
        transformPoint(matrix, mesh.position[i * 3], mesh.position[i * 3 + 1], mesh.position[i * 3 + 2], x, y, z);
        obj << "v " << x << " " << y << " " << z;
        if (useColor) {
          obj << " " << (mesh.color[i * 4] / 255.f) << " " << (mesh.color[i * 4 + 1] / 255.f) << " " << (mesh.color[i * 4 + 2] / 255.f);
        }
        obj << "\n";
      }
      for (size_t i = 0; i < verts; i += 1) obj << "p " << (vBase + static_cast<int>(i)) << "\n";
      vBase += static_cast<int>(verts);
      written += 1;
      continue;
    }
    if (mesh.indices.empty()) continue;
    const size_t verts = mesh.position.size() / 3;
    if (verts == 0) continue;
    const bool useUv = mesh.hasUv && mesh.uv.size() == verts * 2;
    const bool useNrm = mesh.normal.size() == verts * 3;
    float matrix[16];
    modelMatrix(piece, matrix);
    const std::string material = "mat" + std::to_string(written);
    std::string name = piece.name.empty() ? "model" : piece.name;
    for (char& ch : name) {
      if (ch == '\n' || ch == '\r' || ch == ' ') ch = '_';
    }
    obj << "o " << name << "\nusemtl " << material << "\n";
    for (size_t i = 0; i < verts; i += 1) {
      float x, y, z;
      transformPoint(matrix, mesh.position[i * 3], mesh.position[i * 3 + 1], mesh.position[i * 3 + 2], x, y, z);
      obj << "v " << x << " " << y << " " << z << "\n";
    }
    if (useUv) {
      for (size_t i = 0; i < verts; i += 1) obj << "vt " << mesh.uv[i * 2] << " " << (1.f - mesh.uv[i * 2 + 1]) << "\n";
    }
    if (useNrm) {
      for (size_t i = 0; i < verts; i += 1) {
        float x, y, z;
        transformNormal(matrix, piece.scale == 0.f ? 1.f : piece.scale, mesh.normal[i * 3], mesh.normal[i * 3 + 1], mesh.normal[i * 3 + 2], x, y, z);
        obj << "vn " << x << " " << y << " " << z << "\n";
      }
    }
    for (size_t i = 0; i + 2 < mesh.indices.size(); i += 3) {
      const uint32_t a = mesh.indices[i];
      const uint32_t b = mesh.indices[i + 1];
      const uint32_t c = mesh.indices[i + 2];
      if (a >= verts || b >= verts || c >= verts) continue;
      const int ia = vBase + static_cast<int>(a);
      const int ib = vBase + static_cast<int>(b);
      const int ic = vBase + static_cast<int>(c);
      const int ta = vtBase + static_cast<int>(a);
      const int tb = vtBase + static_cast<int>(b);
      const int tc = vtBase + static_cast<int>(c);
      const int na = vnBase + static_cast<int>(a);
      const int nb = vnBase + static_cast<int>(b);
      const int nc = vnBase + static_cast<int>(c);
      if (useUv && useNrm) obj << "f " << ia << "/" << ta << "/" << na << " " << ib << "/" << tb << "/" << nb << " " << ic << "/" << tc << "/" << nc << "\n";
      else if (useUv) obj << "f " << ia << "/" << ta << " " << ib << "/" << tb << " " << ic << "/" << tc << "\n";
      else if (useNrm) obj << "f " << ia << "//" << na << " " << ib << "//" << nb << " " << ic << "//" << nc << "\n";
      else obj << "f " << ia << " " << ib << " " << ic << "\n";
    }
    vBase += static_cast<int>(verts);
    if (useUv) vtBase += static_cast<int>(verts);
    if (useNrm) vnBase += static_cast<int>(verts);
    mtl << "newmtl " << material << "\nKd 1 1 1\nKs 0 0 0\nillum 1\n";
    if (piece.image && !piece.image->empty()) {
      const std::string fileName = stem + "-" + std::to_string(images) + imageExt(piece.mime);
      if (!writeBytes(joinPath(directory, fileName), piece.image->data(), piece.image->size())) return false;
      mtl << "map_Kd " << fileName << "\n";
      images += 1;
    }
    mtl << "\n";
    written += 1;
  }
  if (written == 0) return false;
  const std::string objText = obj.str();
  const std::string mtlText = mtl.str();
  return writeBytes(joinPath(directory, stem + ".obj"), objText.data(), objText.size()) && writeBytes(joinPath(directory, stem + ".mtl"), mtlText.data(), mtlText.size());
}
