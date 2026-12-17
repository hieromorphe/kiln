#include "mesh.hpp"

#include "meshoptimizer.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <locale>
#include <sstream>

namespace {

constexpr uint32_t kMaxVertices = 6000000;

}  // namespace

bool loadObjFile(const std::string& path, Mesh& out);
bool loadPlyFile(const std::string& path, Mesh& out);
bool loadGltfFile(const std::string& path, Mesh& out);

float weldCell(float minX, float minY, float minZ, float maxX, float maxY, float maxZ, uint64_t faces, uint32_t target) {
  const float dx = std::max(maxX - minX, 1e-4f);
  const float dy = std::max(maxY - minY, 1e-4f);
  const float dz = std::max(maxZ - minZ, 1e-4f);
  const float diagonal = std::sqrt(dx * dx + dy * dy + dz * dz);
  const float spacing = diagonal / std::max(std::sqrt(static_cast<double>(faces)), 1.0);
  const float cell = spacing * std::sqrt(static_cast<double>(faces) / std::max(target, 1u)) * 0.9f;
  return std::max(cell, 1e-6f);
}

Weld::Weld(Mesh& target, bool quantizeIn, float cellIn) : mesh(&target), quantize(quantizeIn), cell(cellIn > 0 ? cellIn : 1e-6f) {
  mesh->position.reserve(1024);
  mesh->indices.reserve(1024);
}

uint32_t Weld::add(uint64_t id, float x, float y, float z, float u, float v, uint8_t r, uint8_t g, uint8_t b) {
  if (u != 0.f || v != 0.f) hasUv = true;
  if (r != 255 || g != 255 || b != 255) hasColor = true;
  if (quantize) {
    Cell key{
        static_cast<int>(std::floor(x / cell)),
        static_cast<int>(std::floor(y / cell)),
        static_cast<int>(std::floor(z / cell)),
        static_cast<int>(std::floor(u * 64.f)),
        static_cast<int>(std::floor(v * 64.f)),
    };
    const auto found = cells.find(key);
    if (found != cells.end()) return found->second;
    if (mesh->position.size() / 3 >= kMaxVertices) return UINT32_MAX;
    const auto index = static_cast<uint32_t>(mesh->position.size() / 3);
    cells.emplace(key, index);
    mesh->position.insert(mesh->position.end(), {x, y, z});
    mesh->uv.insert(mesh->uv.end(), {u, v});
    mesh->color.insert(mesh->color.end(), {r, g, b, 255});
    return index;
  }
  const auto found = exact.find(id);
  if (found != exact.end()) return found->second;
  if (mesh->position.size() / 3 >= kMaxVertices) return UINT32_MAX;
  const auto index = static_cast<uint32_t>(mesh->position.size() / 3);
  exact.emplace(id, index);
  mesh->position.insert(mesh->position.end(), {x, y, z});
  mesh->uv.insert(mesh->uv.end(), {u, v});
  mesh->color.insert(mesh->color.end(), {r, g, b, 255});
  return index;
}

bool Weld::triangle(uint32_t a, uint32_t b, uint32_t c) {
  if (a == UINT32_MAX || b == UINT32_MAX || c == UINT32_MAX) return false;
  if (a == b || b == c || a == c) return false;
  mesh->indices.insert(mesh->indices.end(), {a, b, c});
  return true;
}

void computeNormals(Mesh& mesh) {
  const size_t count = mesh.position.size() / 3;
  mesh.normal.assign(count * 3, 0.f);
  for (size_t i = 0; i + 2 < mesh.indices.size(); i += 3) {
    const uint32_t ia = mesh.indices[i];
    const uint32_t ib = mesh.indices[i + 1];
    const uint32_t ic = mesh.indices[i + 2];
    if (ia >= count || ib >= count || ic >= count) continue;
    const float* a = &mesh.position[ia * 3];
    const float* b = &mesh.position[ib * 3];
    const float* c = &mesh.position[ic * 3];
    const float abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const float acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
    const float nx = aby * acz - abz * acy;
    const float ny = abz * acx - abx * acz;
    const float nz = abx * acy - aby * acx;
    for (uint32_t id : {ia, ib, ic}) {
      mesh.normal[id * 3] += nx;
      mesh.normal[id * 3 + 1] += ny;
      mesh.normal[id * 3 + 2] += nz;
    }
  }
  for (size_t i = 0; i < count; i += 1) {
    float* n = &mesh.normal[i * 3];
    const float length = std::sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    if (length > 1e-12f) {
      n[0] /= length;
      n[1] /= length;
      n[2] /= length;
    } else {
      n[0] = 0;
      n[1] = 1;
      n[2] = 0;
    }
  }
}

void finishMesh(Mesh& mesh, uint64_t sourceTriangles, bool shifted) {
  if (mesh.indices.size() < 3 || mesh.position.size() < 9) {
    mesh.ok = false;
    if (mesh.error.empty()) mesh.error = "This file has no triangles. A point cloud cannot be drawn.";
    return;
  }
  computeNormals(mesh);
  mesh.minX = mesh.minY = mesh.minZ = 1e30f;
  mesh.maxX = mesh.maxY = mesh.maxZ = -1e30f;
  for (size_t i = 0; i + 2 < mesh.position.size(); i += 3) {
    mesh.minX = std::min(mesh.minX, mesh.position[i]);
    mesh.minY = std::min(mesh.minY, mesh.position[i + 1]);
    mesh.minZ = std::min(mesh.minZ, mesh.position[i + 2]);
    mesh.maxX = std::max(mesh.maxX, mesh.position[i]);
    mesh.maxY = std::max(mesh.maxY, mesh.position[i + 1]);
    mesh.maxZ = std::max(mesh.maxZ, mesh.position[i + 2]);
  }
  mesh.ok = true;
  std::ostringstream note;
  const uint32_t kept = meshTriangles(mesh);
  if (sourceTriangles > kept) {
    note << "Drawing " << kept << " of about " << sourceTriangles << " triangles so the phone can move the scan. ";
  }
  if (shifted) note << "Coordinates sat far from the origin and were shifted so the scan stays sharp. ";
  mesh.note = note.str();
}

bool loadModelFile(const std::string& path, Mesh& out) {
  out = Mesh{};
  const auto dot = path.find_last_of('.');
  std::string ext = dot == std::string::npos ? "" : path.substr(dot + 1);
  for (char& c : ext) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  bool ok = false;
  if (ext == "obj") ok = loadObjFile(path, out);
  else if (ext == "ply") ok = loadPlyFile(path, out);
  else if (ext == "glb" || ext == "gltf") ok = loadGltfFile(path, out);
  else {
    out.error = "Kiln native reads OBJ, PLY, GLB, and glTF.";
    return false;
  }
  if (!ok || !out.ok) {
    if (out.error.empty()) out.error = "The file could not be read.";
    return false;
  }
  return true;
}

bool writeGlbFile(const Mesh& mesh, const std::string& path, const std::vector<uint8_t>* image, const std::string& mime) {
  if (!mesh.ok || mesh.indices.empty()) return false;
  const bool useImage = image && !image->empty();
  const bool useUv = mesh.hasUv && mesh.uv.size() == mesh.position.size() / 3 * 2;
  const bool useColor = mesh.hasColor && mesh.color.size() == mesh.position.size() / 3 * 4;
  std::vector<uint8_t> bin;
  auto append = [&](const void* data, size_t bytes) {
    const auto* p = static_cast<const uint8_t*>(data);
    bin.insert(bin.end(), p, p + bytes);
    while (bin.size() % 4) bin.push_back(0);
  };
  const auto align = [](size_t n) { return (n + 3u) & ~size_t{3}; };

  size_t cursor = 0;
  const size_t indexOff = cursor;
  append(mesh.indices.data(), mesh.indices.size() * sizeof(uint32_t));
  cursor = align(indexOff + mesh.indices.size() * sizeof(uint32_t));
  const size_t posOff = cursor;
  append(mesh.position.data(), mesh.position.size() * sizeof(float));
  cursor = align(posOff + mesh.position.size() * sizeof(float));
  const size_t nrmOff = cursor;
  append(mesh.normal.data(), mesh.normal.size() * sizeof(float));
  cursor = align(nrmOff + mesh.normal.size() * sizeof(float));
  size_t uvOff = 0;
  if (useUv) {
    uvOff = cursor;
    append(mesh.uv.data(), mesh.uv.size() * sizeof(float));
    cursor = align(uvOff + mesh.uv.size() * sizeof(float));
  }
  size_t colOff = 0;
  if (useColor) {
    colOff = cursor;
    append(mesh.color.data(), mesh.color.size());
    cursor = align(colOff + mesh.color.size());
  }
  size_t imgOff = 0;
  if (useImage) {
    imgOff = cursor;
    append(image->data(), image->size());
    cursor = align(imgOff + image->size());
  }

  const uint32_t verts = static_cast<uint32_t>(mesh.position.size() / 3);
  int nextAccessor = 0;
  const int accPos = nextAccessor++;
  const int accNrm = nextAccessor++;
  const int accIdx = nextAccessor++;
  const int accUv = useUv ? nextAccessor++ : -1;
  const int accCol = useColor ? nextAccessor++ : -1;
  int nextView = 0;
  const int viewIdx = nextView++;
  const int viewPos = nextView++;
  const int viewNrm = nextView++;
  const int viewUv = useUv ? nextView++ : -1;
  const int viewCol = useColor ? nextView++ : -1;
  const int viewImg = useImage ? nextView++ : -1;

  std::ostringstream json;
  json.imbue(std::locale::classic());
  json << std::setprecision(8);
  json << "{\"asset\":{\"version\":\"2.0\",\"generator\":\"Kiln\"},\"scene\":0,\"scenes\":[{\"nodes\":[0]}],\"nodes\":[{\"mesh\":0}],";
  json << "\"materials\":[{\"doubleSided\":true,\"pbrMetallicRoughness\":{\"baseColorFactor\":[1,1,1,1],\"metallicFactor\":0,\"roughnessFactor\":1";
  if (useImage) json << ",\"baseColorTexture\":{\"index\":0}";
  json << "}}]";
  if (useImage) {
    json << ",\"textures\":[{\"sampler\":0,\"source\":0}],\"samplers\":[{\"magFilter\":9729,\"minFilter\":9987,\"wrapS\":10497,\"wrapT\":10497}]";
    json << ",\"images\":[{\"mimeType\":\"" << (mime.empty() ? "image/png" : mime) << "\",\"bufferView\":" << viewImg << "}]";
  }
  json << ",\"meshes\":[{\"primitives\":[{\"mode\":4,\"material\":0,\"indices\":" << accIdx << ",\"attributes\":{\"POSITION\":" << accPos
       << ",\"NORMAL\":" << accNrm;
  if (useUv) json << ",\"TEXCOORD_0\":" << accUv;
  if (useColor) json << ",\"COLOR_0\":" << accCol;
  json << "}}]}],\"accessors\":[";
  json << "{\"bufferView\":" << viewPos << ",\"componentType\":5126,\"count\":" << verts << ",\"type\":\"VEC3\",\"min\":[" << mesh.minX << ","
       << mesh.minY << "," << mesh.minZ << "],\"max\":[" << mesh.maxX << "," << mesh.maxY << "," << mesh.maxZ << "]}";
  json << ",{\"bufferView\":" << viewNrm << ",\"componentType\":5126,\"count\":" << verts << ",\"type\":\"VEC3\"}";
  json << ",{\"bufferView\":" << viewIdx << ",\"componentType\":5125,\"count\":" << mesh.indices.size() << ",\"type\":\"SCALAR\"}";
  if (useUv) json << ",{\"bufferView\":" << viewUv << ",\"componentType\":5126,\"count\":" << verts << ",\"type\":\"VEC2\"}";
  if (useColor) json << ",{\"bufferView\":" << viewCol << ",\"componentType\":5121,\"count\":" << verts << ",\"normalized\":true,\"type\":\"VEC4\"}";
  json << "],\"bufferViews\":[";
  auto view = [&](int index, size_t off, size_t len, const char* target) {
    if (index > 0) json << ",";
    json << "{\"buffer\":0,\"byteOffset\":" << off << ",\"byteLength\":" << len;
    if (target) json << ",\"target\":" << target;
    json << "}";
  };
  view(viewIdx, indexOff, mesh.indices.size() * sizeof(uint32_t), "34963");
  view(viewPos, posOff, mesh.position.size() * sizeof(float), "34962");
  view(viewNrm, nrmOff, mesh.normal.size() * sizeof(float), "34962");
  if (useUv) view(viewUv, uvOff, mesh.uv.size() * sizeof(float), "34962");
  if (useColor) view(viewCol, colOff, mesh.color.size(), "34962");
  if (useImage) view(viewImg, imgOff, image->size(), nullptr);
  json << "],\"buffers\":[{\"byteLength\":" << bin.size() << "}]}";
  std::string text = json.str();
  while (text.size() % 4) text.push_back(' ');

  const uint32_t jsonLen = static_cast<uint32_t>(text.size());
  const uint32_t binLen = static_cast<uint32_t>(bin.size());
  const uint32_t total = 12u + 8u + jsonLen + 8u + binLen;
  std::ofstream file(path, std::ios::binary);
  if (!file) return false;
  auto u32 = [&](uint32_t v) { file.write(reinterpret_cast<const char*>(&v), 4); };
  u32(0x46546C67u);
  u32(2u);
  u32(total);
  u32(jsonLen);
  u32(0x4E4F534Au);
  file.write(text.data(), text.size());
  u32(binLen);
  u32(0x004E4942u);
  file.write(reinterpret_cast<const char*>(bin.data()), bin.size());
  return static_cast<bool>(file);
}

struct PackedBuffer {
  std::vector<uint8_t> bytes;
  bool compressed = false;
  int stride = 0;
  int count = 0;
  const char* mode = "ATTRIBUTES";
};

PackedBuffer packBuffer(const void* data, size_t bytes, int stride, const char* mode) {
  PackedBuffer out;
  if (data && bytes > 0) out.bytes.assign(static_cast<const uint8_t*>(data), static_cast<const uint8_t*>(data) + bytes);
  if (!data || stride <= 0 || bytes == 0 || bytes % static_cast<size_t>(stride) != 0) return out;
  const size_t count = bytes / static_cast<size_t>(stride);
  if (count == 0) return out;
  meshopt_encodeVertexVersion(0);
  meshopt_encodeIndexVersion(0);
  std::vector<unsigned char> packed;
  size_t size = 0;
  if (std::strcmp(mode, "TRIANGLES") == 0) {
    if (stride != 4 || count % 3 != 0) return out;
    const auto* indices = static_cast<const unsigned int*>(data);
    unsigned int maxIndex = 0;
    for (size_t i = 0; i < count; i += 1) maxIndex = std::max(maxIndex, indices[i]);
    packed.resize(meshopt_encodeIndexBufferBound(count, static_cast<size_t>(maxIndex) + 1));
    size = meshopt_encodeIndexBuffer(packed.data(), packed.size(), indices, count);
  } else {
    if (stride % 4 != 0 || stride > 256) return out;
    packed.resize(meshopt_encodeVertexBufferBound(count, static_cast<size_t>(stride)));
    size = meshopt_encodeVertexBuffer(packed.data(), packed.size(), data, count, static_cast<size_t>(stride));
  }
  if (size == 0 || size + 32 >= bytes) return out;
  out.bytes.assign(packed.begin(), packed.begin() + static_cast<std::ptrdiff_t>(size));
  out.compressed = true;
  out.stride = stride;
  out.count = static_cast<int>(count);
  out.mode = mode;
  return out;
}

bool writeSceneGlb(const std::vector<ScenePiece>& pieces, const std::string& path, bool meshopt, int* compressed) {
  if (compressed) *compressed = 0;
  std::vector<const ScenePiece*> live;
  for (const ScenePiece& piece : pieces) {
    if (piece.mesh && piece.mesh->ok && (piece.mesh->points || !piece.mesh->indices.empty())) live.push_back(&piece);
  }
  if (live.empty()) return false;
  if (!meshopt && live.size() == 1 && !live[0]->mesh->points && live[0]->x == 0.f && live[0]->y == 0.f && live[0]->z == 0.f && live[0]->yaw == 0.f && live[0]->pitch == 0.f && live[0]->roll == 0.f &&
      live[0]->scale == 1.f) {
    return writeGlbFile(*live[0]->mesh, path, live[0]->image, live[0]->mime);
  }

  std::vector<uint8_t> bin;
  auto append = [&](const void* data, size_t bytes) {
    if (data && bytes > 0) {
      const auto* bytesPtr = static_cast<const uint8_t*>(data);
      bin.insert(bin.end(), bytesPtr, bytesPtr + bytes);
    }
    while (bin.size() % 4) bin.push_back(0);
  };
  struct View {
    size_t off;
    size_t len;
    const char* target;
    bool compressed = false;
    int stride = 0;
    int count = 0;
    const char* mode = "ATTRIBUTES";
  };
  std::vector<View> views;
  std::ostringstream accessors;
  std::ostringstream meshes;
  std::ostringstream nodes;
  std::ostringstream materials;
  std::ostringstream textures;
  std::ostringstream images;
  accessors.imbue(std::locale::classic());
  accessors << std::setprecision(8);
  int accessor = 0;
  int imageCount = 0;
  for (size_t i = 0; i < live.size(); i += 1) {
    const Mesh& mesh = *live[i]->mesh;
    const auto addView = [&](const void* data, size_t bytes, const char* target, int stride) {
      PackedBuffer packed;
      if (meshopt && target) {
        packed = packBuffer(data, bytes, stride, std::strcmp(target, "34963") == 0 ? "TRIANGLES" : "ATTRIBUTES");
      } else if (data && bytes > 0) {
        packed.bytes.assign(static_cast<const uint8_t*>(data), static_cast<const uint8_t*>(data) + bytes);
      }
      views.push_back({bin.size(), packed.bytes.size(), target, packed.compressed, packed.stride, packed.count, packed.mode});
      append(packed.bytes.data(), packed.bytes.size());
      return static_cast<int>(views.size() - 1);
    };
    if (mesh.points) {
      const bool useColor = mesh.hasColor && mesh.color.size() == mesh.position.size() / 3 * 4;
      const int viewPos = addView(mesh.position.data(), mesh.position.size() * sizeof(float), "34962", 12);
      const int viewCol = useColor ? addView(mesh.color.data(), mesh.color.size(), "34962", 4) : -1;
      const uint32_t verts = static_cast<uint32_t>(mesh.position.size() / 3);
      const int accPos = accessor++;
      const int accCol = useColor ? accessor++ : -1;
      if (i) accessors << ",";
      accessors << "{\"bufferView\":" << viewPos << ",\"componentType\":5126,\"count\":" << verts << ",\"type\":\"VEC3\",\"min\":[" << mesh.minX << ","
                << mesh.minY << "," << mesh.minZ << "],\"max\":[" << mesh.maxX << "," << mesh.maxY << "," << mesh.maxZ << "]}";
      if (useColor) accessors << ",{\"bufferView\":" << viewCol << ",\"componentType\":5121,\"count\":" << verts << ",\"normalized\":true,\"type\":\"VEC4\"}";
      if (i) meshes << ",";
      meshes << "{\"primitives\":[{\"mode\":0,\"material\":" << i << ",\"attributes\":{\"POSITION\":" << accPos;
      if (useColor) meshes << ",\"COLOR_0\":" << accCol;
      meshes << "}}]}";
      if (i) nodes << ",";
      const float yaw = live[i]->yaw;
      const float pitch = live[i]->pitch;
      const float roll = live[i]->roll;
      const float s = live[i]->scale == 0.f ? 1.f : live[i]->scale;
      const float cy = std::cos(yaw * 0.5f);
      const float sy = std::sin(yaw * 0.5f);
      const float cx = std::cos(pitch * 0.5f);
      const float sx = std::sin(pitch * 0.5f);
      const float cz = std::cos(roll * 0.5f);
      const float sz = std::sin(roll * 0.5f);
      const float ix = sx * cz;
      const float iy = -sx * sz;
      const float iz = cx * sz;
      const float iw = cx * cz;
      const float qx = cy * ix + sy * iz;
      const float qy = cy * iy + sy * iw;
      const float qz = cy * iz - sy * ix;
      const float qw = cy * iw - sy * iy;
      nodes << "{\"mesh\":" << i << ",\"translation\":[" << live[i]->x << "," << live[i]->y << "," << live[i]->z << "]";
      if (std::fabs(s - 1.f) > 1e-5f) nodes << ",\"scale\":[" << s << "," << s << "," << s << "]";
      if (std::fabs(yaw) + std::fabs(pitch) + std::fabs(roll) > 1e-5f) nodes << ",\"rotation\":[" << qx << "," << qy << "," << qz << "," << qw << "]";
      nodes << "}";
      if (i) materials << ",";
      materials << "{\"doubleSided\":true,\"pbrMetallicRoughness\":{\"baseColorFactor\":[1,1,1,1],\"metallicFactor\":0,\"roughnessFactor\":1}}";
      continue;
    }
    const bool useImage = live[i]->image && !live[i]->image->empty();
    const bool useUv = mesh.hasUv && mesh.uv.size() == mesh.position.size() / 3 * 2;
    const bool useColor = mesh.hasColor && mesh.color.size() == mesh.position.size() / 3 * 4;
    const int viewIdx = addView(mesh.indices.data(), mesh.indices.size() * sizeof(uint32_t), "34963", 4);
    const int viewPos = addView(mesh.position.data(), mesh.position.size() * sizeof(float), "34962", 12);
    const int viewNrm = addView(mesh.normal.data(), mesh.normal.size() * sizeof(float), "34962", 12);
    const int viewUv = useUv ? addView(mesh.uv.data(), mesh.uv.size() * sizeof(float), "34962", 8) : -1;
    const int viewCol = useColor ? addView(mesh.color.data(), mesh.color.size(), "34962", 4) : -1;
    const int viewImg = useImage ? addView(live[i]->image->data(), live[i]->image->size(), nullptr, 0) : -1;
    const uint32_t verts = static_cast<uint32_t>(mesh.position.size() / 3);
    const int accPos = accessor++;
    const int accNrm = accessor++;
    const int accIdx = accessor++;
    const int accUv = useUv ? accessor++ : -1;
    const int accCol = useColor ? accessor++ : -1;
    if (i) accessors << ",";
    accessors << "{\"bufferView\":" << viewPos << ",\"componentType\":5126,\"count\":" << verts << ",\"type\":\"VEC3\",\"min\":[" << mesh.minX << ","
              << mesh.minY << "," << mesh.minZ << "],\"max\":[" << mesh.maxX << "," << mesh.maxY << "," << mesh.maxZ << "]}";
    accessors << ",{\"bufferView\":" << viewNrm << ",\"componentType\":5126,\"count\":" << verts << ",\"type\":\"VEC3\"}";
    accessors << ",{\"bufferView\":" << viewIdx << ",\"componentType\":5125,\"count\":" << mesh.indices.size() << ",\"type\":\"SCALAR\"}";
    if (useUv) accessors << ",{\"bufferView\":" << viewUv << ",\"componentType\":5126,\"count\":" << verts << ",\"type\":\"VEC2\"}";
    if (useColor) accessors << ",{\"bufferView\":" << viewCol << ",\"componentType\":5121,\"count\":" << verts << ",\"normalized\":true,\"type\":\"VEC4\"}";
    if (i) meshes << ",";
    meshes << "{\"primitives\":[{\"mode\":4,\"material\":" << i << ",\"indices\":" << accIdx << ",\"attributes\":{\"POSITION\":" << accPos << ",\"NORMAL\":" << accNrm;
    if (useUv) meshes << ",\"TEXCOORD_0\":" << accUv;
    if (useColor) meshes << ",\"COLOR_0\":" << accCol;
    meshes << "}}]}";
    if (i) nodes << ",";
    const float yaw = live[i]->yaw;
    const float pitch = live[i]->pitch;
    const float roll = live[i]->roll;
    const float s = live[i]->scale == 0.f ? 1.f : live[i]->scale;
    const float cy = std::cos(yaw * 0.5f);
    const float sy = std::sin(yaw * 0.5f);
    const float cx = std::cos(pitch * 0.5f);
    const float sx = std::sin(pitch * 0.5f);
    const float cz = std::cos(roll * 0.5f);
    const float sz = std::sin(roll * 0.5f);
    const float ix = sx * cz;
    const float iy = -sx * sz;
    const float iz = cx * sz;
    const float iw = cx * cz;
    const float qx = cy * ix + sy * iz;
    const float qy = cy * iy + sy * iw;
    const float qz = cy * iz - sy * ix;
    const float qw = cy * iw - sy * iy;
    nodes << "{\"mesh\":" << i << ",\"translation\":[" << live[i]->x << "," << live[i]->y << "," << live[i]->z << "]";
    if (std::fabs(s - 1.f) > 1e-5f) nodes << ",\"scale\":[" << s << "," << s << "," << s << "]";
    if (std::fabs(yaw) + std::fabs(pitch) + std::fabs(roll) > 1e-5f) nodes << ",\"rotation\":[" << qx << "," << qy << "," << qz << "," << qw << "]";
    nodes << "}";
    if (i) materials << ",";
    materials << "{\"doubleSided\":true,\"pbrMetallicRoughness\":{\"baseColorFactor\":[1,1,1,1],\"metallicFactor\":0,\"roughnessFactor\":1";
    if (useImage) materials << ",\"baseColorTexture\":{\"index\":" << imageCount << "}";
    materials << "}}";
    if (useImage) {
      if (imageCount) {
        textures << ",";
        images << ",";
      }
      textures << "{\"sampler\":0,\"source\":" << imageCount << "}";
      images << "{\"mimeType\":\"" << (live[i]->mime.empty() ? "image/png" : live[i]->mime) << "\",\"bufferView\":" << viewImg << "}";
      imageCount += 1;
    }
  }
  std::ostringstream json;
  json.imbue(std::locale::classic());
  json << std::setprecision(8);
  bool anyCompressed = false;
  for (const View& view : views) anyCompressed = anyCompressed || view.compressed;
  if (compressed) {
    int count = 0;
    for (const View& view : views)
      if (view.compressed) count += 1;
    *compressed = count;
  }
  json << "{";
  if (anyCompressed) json << "\"extensionsUsed\":[\"EXT_meshopt_compression\"],\"extensionsRequired\":[\"EXT_meshopt_compression\"],";
  json << "\"asset\":{\"version\":\"2.0\",\"generator\":\"Kiln\"},\"scene\":0,\"scenes\":[{\"nodes\":[";
  for (size_t i = 0; i < live.size(); i += 1) {
    if (i) json << ",";
    json << i;
  }
  json << "]}],\"nodes\":[" << nodes.str() << "],\"materials\":[" << materials.str() << "]";
  if (imageCount) json << ",\"textures\":[" << textures.str() << "],\"images\":[" << images.str() << "],\"samplers\":[{\"magFilter\":9729,\"minFilter\":9987}]";
  json << ",\"meshes\":[" << meshes.str() << "],\"accessors\":[" << accessors.str() << "],\"bufferViews\":[";
  for (size_t i = 0; i < views.size(); i += 1) {
    if (i) json << ",";
    json << "{\"buffer\":0,\"byteOffset\":" << views[i].off << ",\"byteLength\":" << views[i].len;
    if (views[i].compressed) {
      json << ",\"byteStride\":" << views[i].stride << ",\"extensions\":{\"EXT_meshopt_compression\":{\"buffer\":0,\"byteOffset\":" << views[i].off
           << ",\"byteLength\":" << views[i].len << ",\"byteStride\":" << views[i].stride << ",\"count\":" << views[i].count << ",\"mode\":\"" << views[i].mode
           << "\"}}";
    }
    if (views[i].target) json << ",\"target\":" << views[i].target;
    json << "}";
  }
  json << "],\"buffers\":[{\"byteLength\":" << bin.size() << "}]}";
  std::string text = json.str();
  while (text.size() % 4) text.push_back(' ');
  const uint32_t jsonLen = static_cast<uint32_t>(text.size());
  const uint32_t binLen = static_cast<uint32_t>(bin.size());
  const uint32_t total = 12u + 8u + jsonLen + 8u + binLen;
  std::ofstream file(path, std::ios::binary);
  if (!file) return false;
  auto u32 = [&](uint32_t v) { file.write(reinterpret_cast<const char*>(&v), 4); };
  u32(0x46546C67u);
  u32(2u);
  u32(total);
  u32(jsonLen);
  u32(0x4E4F534Au);
  file.write(text.data(), text.size());
  u32(binLen);
  u32(0x004E4942u);
  file.write(reinterpret_cast<const char*>(bin.data()), bin.size());
  return static_cast<bool>(file);
}
