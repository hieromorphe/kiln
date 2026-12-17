#define CGLTF_IMPLEMENTATION
#include "cgltf.h"

#include "mesh.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <fstream>
#include <sstream>
#include <vector>

namespace {

bool readFileBytes(const std::string& path, std::vector<uint8_t>& out) {
  std::ifstream file(path, std::ios::binary);
  if (!file) return false;
  file.seekg(0, std::ios::end);
  const auto length = file.tellg();
  if (length <= 0) return false;
  file.seekg(0);
  out.resize(static_cast<size_t>(length));
  file.read(reinterpret_cast<char*>(out.data()), length);
  return static_cast<bool>(file);
}

std::string directoryOf(const std::string& path) {
  const auto slash = path.find_last_of("/\\");
  return slash == std::string::npos ? std::string() : path.substr(0, slash + 1);
}

}  // namespace

namespace {

bool fillPointCloud(cgltf_data* data, Mesh& out, bool shifted, float sx, float sy, float sz, float minX, float maxX, float minY, float maxY, float minZ, float maxZ, uint64_t source) {
  const int cap = 4000000;
  const int step = source > static_cast<uint64_t>(cap) ? static_cast<int>((source + cap - 1) / cap) : 1;
  int stored = 0;
  bool hasColor = false;
  for (cgltf_size mi = 0; mi < data->meshes_count; mi += 1) {
    const cgltf_mesh& mesh = data->meshes[mi];
    for (cgltf_size pi = 0; pi < mesh.primitives_count; pi += 1) {
      const cgltf_primitive& prim = mesh.primitives[pi];
      if (prim.type != cgltf_primitive_type_points) continue;
      const cgltf_accessor* position = nullptr;
      const cgltf_accessor* color = nullptr;
      for (cgltf_size ai = 0; ai < prim.attributes_count; ai += 1) {
        if (prim.attributes[ai].type == cgltf_attribute_type_position) position = prim.attributes[ai].data;
        if (prim.attributes[ai].type == cgltf_attribute_type_color && prim.attributes[ai].index == 0) color = prim.attributes[ai].data;
      }
      if (!position) continue;
      for (cgltf_size i = 0; i < position->count; i += static_cast<cgltf_size>(step)) {
        float p[3] = {};
        cgltf_accessor_read_float(position, i, p, 3);
        out.position.push_back(p[0] - sx);
        out.position.push_back(p[1] - sy);
        out.position.push_back(p[2] - sz);
        float c[4] = {1, 1, 1, 1};
        if (color && i < color->count) {
          hasColor = true;
          cgltf_accessor_read_float(color, i, c, 4);
        }
        out.color.push_back(static_cast<uint8_t>(std::clamp(c[0], 0.f, 1.f) * 255.f));
        out.color.push_back(static_cast<uint8_t>(std::clamp(c[1], 0.f, 1.f) * 255.f));
        out.color.push_back(static_cast<uint8_t>(std::clamp(c[2], 0.f, 1.f) * 255.f));
        out.color.push_back(255);
        stored += 1;
        if (stored >= cap) break;
      }
      if (stored >= cap) break;
    }
    if (stored >= cap) break;
  }
  if (stored <= 0) {
    out.error = "This point cloud has no points.";
    return false;
  }
  if (!hasColor) out.color.clear();
  out.hasColor = hasColor && out.color.size() == out.position.size() / 3 * 4;
  if (!out.hasColor) out.color.clear();
  out.points = true;
  out.normal.assign(out.position.size(), 0.f);
  for (size_t i = 1; i < out.normal.size(); i += 3) out.normal[i] = 1.f;
  out.minX = minX;
  out.maxX = maxX;
  out.minY = minY;
  out.maxY = maxY;
  out.minZ = minZ;
  out.maxZ = maxZ;
  out.ok = true;
  std::ostringstream note;
  if (static_cast<uint64_t>(stored) < source) note << "Point cloud. Drawing " << stored << " of " << source << " points.";
  else note << "Point cloud, " << stored << " points.";
  note << " It stays in the scene with any mesh.";
  if (shifted) note << " Coordinates sat far from the origin and were shifted so the scan stays sharp.";
  out.note = note.str();
  return true;
}

}  // namespace

bool loadGltfFile(const std::string& path, Mesh& out) {
  cgltf_options options = {};
  cgltf_data* data = nullptr;
  if (cgltf_parse_file(&options, path.c_str(), &data) != cgltf_result_success || !data) {
    out.error = "Could not parse this GLB or glTF.";
    return false;
  }
  if (cgltf_load_buffers(&options, data, path.c_str()) != cgltf_result_success) {
    cgltf_free(data);
    out.error = "A buffer next to this glTF is missing. Open the folder, not the file alone.";
    return false;
  }

  uint64_t source = 0;
  uint64_t pointSource = 0;
  bool anyTri = false;
  bool anyPoint = false;
  float minX = 1e30f, minY = 1e30f, minZ = 1e30f, maxX = -1e30f, maxY = -1e30f, maxZ = -1e30f;
  bool any = false;
  for (cgltf_size mi = 0; mi < data->meshes_count; mi += 1) {
    const cgltf_mesh& mesh = data->meshes[mi];
    for (cgltf_size pi = 0; pi < mesh.primitives_count; pi += 1) {
      const cgltf_primitive& prim = mesh.primitives[pi];
      const cgltf_accessor* position = nullptr;
      for (cgltf_size ai = 0; ai < prim.attributes_count; ai += 1) {
        if (prim.attributes[ai].type == cgltf_attribute_type_position) position = prim.attributes[ai].data;
      }
      if (!position) continue;
      any = true;
      for (cgltf_size i = 0; i < position->count; i += 1) {
        float p[3] = {};
        cgltf_accessor_read_float(position, i, p, 3);
        minX = std::min(minX, p[0]);
        minY = std::min(minY, p[1]);
        minZ = std::min(minZ, p[2]);
        maxX = std::max(maxX, p[0]);
        maxY = std::max(maxY, p[1]);
        maxZ = std::max(maxZ, p[2]);
      }
      if (prim.type == cgltf_primitive_type_points) {
        anyPoint = true;
        pointSource += position->count;
      } else {
        anyTri = true;
        if (prim.indices) source += prim.indices->count / 3;
        else source += position->count / 3;
      }
    }
  }
  if (!any || (!anyTri && pointSource == 0)) {
    cgltf_free(data);
    out.error = "This GLB has no triangles.";
    return false;
  }
  const float span = std::max(std::max(std::fabs(minX), std::fabs(maxX)), std::max(std::max(std::fabs(minY), std::fabs(maxY)), std::max(std::fabs(minZ), std::fabs(maxZ))));
  const bool shifted = span > 2000.f;
  const float sx = shifted ? (minX + maxX) * 0.5f : 0.f;
  const float sy = shifted ? (minY + maxY) * 0.5f : 0.f;
  const float sz = shifted ? (minZ + maxZ) * 0.5f : 0.f;
  if (shifted) {
    minX -= sx;
    maxX -= sx;
    minY -= sy;
    maxY -= sy;
    minZ -= sz;
    maxZ -= sz;
  }
  if (anyPoint && !anyTri) {
    const bool ok = fillPointCloud(data, out, shifted, sx, sy, sz, minX, maxX, minY, maxY, minZ, maxZ, pointSource);
    cgltf_free(data);
    return ok;
  }
  bool droppedCloud = anyPoint && anyTri;
  const bool quantize = source > kPhoneTriangles;
  Weld weld(out, quantize, quantize ? weldCell(minX, minY, minZ, maxX, maxY, maxZ, source, kPhoneTriangles) : 1.f);
  bool sawUv = false;
  bool sawColor = false;
  uint64_t exactBase = 1;
  for (cgltf_size mi = 0; mi < data->meshes_count; mi += 1) {
    const cgltf_mesh& mesh = data->meshes[mi];
    for (cgltf_size pi = 0; pi < mesh.primitives_count; pi += 1) {
      const cgltf_primitive& prim = mesh.primitives[pi];
      const cgltf_accessor* position = nullptr;
      const cgltf_accessor* uv = nullptr;
      const cgltf_accessor* color = nullptr;
      for (cgltf_size ai = 0; ai < prim.attributes_count; ai += 1) {
        if (prim.attributes[ai].type == cgltf_attribute_type_position) position = prim.attributes[ai].data;
        if (prim.attributes[ai].type == cgltf_attribute_type_texcoord && prim.attributes[ai].index == 0) uv = prim.attributes[ai].data;
        if (prim.attributes[ai].type == cgltf_attribute_type_color && prim.attributes[ai].index == 0) color = prim.attributes[ai].data;
      }
      if (!position) continue;
      if (prim.type == cgltf_primitive_type_points) continue;
      auto add = [&](cgltf_size index) -> uint32_t {
        float p[3] = {};
        cgltf_accessor_read_float(position, index, p, 3);
        float t[2] = {};
        float u = 0, v = 0;
        if (uv && index < uv->count) {
          sawUv = true;
          cgltf_accessor_read_float(uv, index, t, 2);
          u = t[0];
          v = 1.f - t[1];
        }
        float c[4] = {1, 1, 1, 1};
        if (color && index < color->count) {
          sawColor = true;
          cgltf_accessor_read_float(color, index, c, 4);
        }
        const uint64_t id = exactBase + index;
        return weld.add(id, p[0] - sx, p[1] - sy, p[2] - sz, u, v, static_cast<uint8_t>(std::clamp(c[0], 0.f, 1.f) * 255.f),
                        static_cast<uint8_t>(std::clamp(c[1], 0.f, 1.f) * 255.f), static_cast<uint8_t>(std::clamp(c[2], 0.f, 1.f) * 255.f));
      };
      if (prim.indices) {
        for (cgltf_size i = 0; i + 2 < prim.indices->count; i += 3) {
          cgltf_uint a = 0, b = 0, c = 0;
          cgltf_accessor_read_uint(prim.indices, i, &a, 1);
          cgltf_accessor_read_uint(prim.indices, i + 1, &b, 1);
          cgltf_accessor_read_uint(prim.indices, i + 2, &c, 1);
          weld.triangle(add(a), add(b), add(c));
        }
      } else {
        for (cgltf_size i = 0; i + 2 < position->count; i += 3) weld.triangle(add(i), add(i + 1), add(i + 2));
      }
      exactBase += position->count + 1;
      if (out.textureBytes.empty() && prim.material && prim.material->has_pbr_metallic_roughness) {
        const cgltf_texture_view& view = prim.material->pbr_metallic_roughness.base_color_texture;
        if (view.texture && view.texture->image) {
          const cgltf_image* image = view.texture->image;
          if (image->buffer_view && image->buffer_view->buffer && image->buffer_view->buffer->data) {
            const auto* bytes = static_cast<const uint8_t*>(image->buffer_view->buffer->data) + image->buffer_view->offset;
            out.textureBytes.assign(bytes, bytes + image->buffer_view->size);
            out.textureMime = image->mime_type ? image->mime_type : "image/png";
          } else if (image->uri && std::strncmp(image->uri, "data:", 5) != 0) {
            out.textureName = image->uri;
            std::vector<uint8_t> fileBytes;
            const std::string uri = image->uri;
            const bool jpeg = uri.size() >= 4 && (uri.rfind(".jpg") == uri.size() - 4 || uri.rfind(".jpeg") == uri.size() - 5);
            if (readFileBytes(directoryOf(path) + uri, fileBytes)) {
              out.textureBytes = std::move(fileBytes);
              out.textureMime = jpeg ? "image/jpeg" : "image/png";
            }
          }
        }
      }
    }
  }
  cgltf_free(data);
  out.hasUv = sawUv;
  out.hasColor = sawColor;
  if (!out.hasUv) out.uv.clear();
  if (!out.hasColor) out.color.clear();
  finishMesh(out, source, shifted);
  if (droppedCloud && out.ok) {
    if (!out.note.empty()) out.note += " ";
    out.note += "The point cloud in this file was left out. Load the PLY beside the mesh to keep both.";
  }
  return out.ok;
}
