#include "engine.hpp"

#include "esrgan.hpp"
#include "mesh.hpp"
#include "sample.hpp"
#include "trim.hpp"

#include <GLES3/gl3.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <mutex>
#include <sstream>
#include <vector>

namespace {

std::mutex gate;
std::mutex progressGate;
std::atomic<float> progress{0};
std::string detail;
int style = 0;
int viewMode = 0;
int selected = -1;
int tool = 0;
int budget = 0;
bool autoGround = false;
bool autoCenter = false;
bool cullBack = false;
bool showGrid = true;
bool showAxes = true;
bool lowMemory = false;
bool wantShot = false;
bool shotReady = false;
std::vector<uint8_t> shot;
int shotW = 0;
int shotH = 0;
bool dragOn = false;
int dragAxis = -1;
float dragX = 0;
float dragY = 0;
float dragScaleX = 1;
float dragScaleY = 1;

struct Piece {
  Mesh mesh;
  std::vector<uint8_t> rgba;
  int tw = 0;
  int th = 0;
  std::vector<uint8_t> encoded;
  std::string mime;
  float x = 0;
  float y = 0;
  float z = 0;
  float yaw = 0;
  float pitch = 0;
  float roll = 0;
  float scale = 1;
  std::string name;
  int bucket = 0;
  bool visible = true;
  bool locked = false;
  GLuint vao = 0;
  GLuint vbo = 0;
  GLuint ibo = 0;
  GLuint tex = 0;
  int indexCount = 0;
  bool uploadMesh = false;
  bool uploadTex = false;
  bool ready = false;
  bool trimmed = false;
};

std::vector<Piece> pieces;
std::vector<Piece> trash;

GLuint program = 0;
GLint uMvp = -1;
GLint uHasTex = -1;
GLint uPoints = -1;
GLint uPointSize = -1;
float yaw = 0.7f;
float pitch = 0.4f;
float distance = 3.f;
float center[3] = {0, 0, 0};
float radius = 1.f;
int viewW = 1;
int viewH = 1;

const char* kVs = R"(#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
layout(location=2) in vec2 aUv;
layout(location=3) in vec4 aCol;
uniform mat4 uMvp;
uniform int uPoints;
uniform float uPointSize;
out vec3 vN;
out vec2 vUv;
out vec4 vCol;
void main() {
  vN = aNrm;
  vUv = aUv;
  vCol = aCol;
  gl_Position = uMvp * vec4(aPos, 1.0);
  gl_PointSize = uPoints == 1 ? uPointSize : 1.0;
}
)";

const char* kFs = R"(#version 300 es
precision mediump float;
in vec3 vN;
in vec2 vUv;
in vec4 vCol;
uniform sampler2D uTex;
uniform int uHasTex;
uniform int uPoints;
out vec4 frag;
void main() {
  vec4 albedo = vCol;
  if (uHasTex == 1) albedo *= texture(uTex, vUv);
  if (uPoints == 1) {
    vec2 q = gl_PointCoord - vec2(0.5);
    if (dot(q, q) > 0.25) discard;
  }
  // A photo or a point color is already the lit surface. Extra shading washes it out.
  if (uPoints == 1 || uHasTex == 1) {
    frag = vec4(albedo.rgb, 1.0);
    return;
  }
  vec3 n = normalize(vN);
  float lambert = clamp(dot(n, normalize(vec3(0.35, 0.85, 0.25))), 0.0, 1.0);
  float light = 0.55 + 0.45 * lambert;
  frag = vec4(albedo.rgb * light, 1.0);
}
)";

GLuint compile(GLenum type, const char* source) {
  const GLuint shader = glCreateShader(type);
  glShaderSource(shader, 1, &source, nullptr);
  glCompileShader(shader);
  return shader;
}

void lookAt(float* m, float ex, float ey, float ez, float cx, float cy, float cz) {
  float fx = cx - ex, fy = cy - ey, fz = cz - ez;
  float fl = std::sqrt(fx * fx + fy * fy + fz * fz);
  if (fl < 1e-8f) fl = 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  float ux = 0, uy = 1, uz = 0;
  float rx = fy * uz - fz * uy;
  float ry = fz * ux - fx * uz;
  float rz = fx * uy - fy * ux;
  float rl = std::sqrt(rx * rx + ry * ry + rz * rz);
  if (rl < 1e-6f) {
    ux = 1;
    uy = 0;
    uz = 0;
    rx = fy * uz - fz * uy;
    ry = fz * ux - fx * uz;
    rz = fx * uy - fy * ux;
    rl = std::sqrt(rx * rx + ry * ry + rz * rz);
  }
  if (rl < 1e-8f) rl = 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;
  ux = ry * fz - rz * fy;
  uy = rz * fx - rx * fz;
  uz = rx * fy - ry * fx;
  m[0] = rx;
  m[4] = ry;
  m[8] = rz;
  m[12] = -(rx * ex + ry * ey + rz * ez);
  m[1] = ux;
  m[5] = uy;
  m[9] = uz;
  m[13] = -(ux * ex + uy * ey + uz * ez);
  m[2] = -fx;
  m[6] = -fy;
  m[10] = -fz;
  m[14] = fx * ex + fy * ey + fz * ez;
  m[3] = 0;
  m[7] = 0;
  m[11] = 0;
  m[15] = 1;
}

void perspective(float* m, float fovy, float aspect, float near, float far) {
  const float f = 1.f / std::tan(fovy * 0.5f);
  for (int i = 0; i < 16; i += 1) m[i] = 0;
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1.f;
  m[14] = (2.f * far * near) / (near - far);
}

void multiply(float* out, const float* a, const float* b) {
  float r[16];
  for (int c = 0; c < 4; c += 1) {
    for (int row = 0; row < 4; row += 1) {
      r[c * 4 + row] = a[row] * b[c * 4] + a[4 + row] * b[c * 4 + 1] + a[8 + row] * b[c * 4 + 2] + a[12 + row] * b[c * 4 + 3];
    }
  }
  for (int i = 0; i < 16; i += 1) out[i] = r[i];
}

void identity(float* m) {
  for (int i = 0; i < 16; i += 1) m[i] = 0;
  m[0] = m[5] = m[10] = m[15] = 1;
}

struct Measured {
  int index;
  float w, h, d, x, y, z, bulk;
};

float meanOf(const std::vector<Measured>& items, int axis) {
  if (items.empty()) return 0;
  float sum = 0;
  for (const Measured& item : items) sum += axis == 0 ? item.x : axis == 1 ? item.y : item.z;
  return sum / static_cast<float>(items.size());
}

float gapOf(const std::vector<Measured>& items) {
  std::vector<float> widths;
  for (const Measured& item : items) widths.push_back(std::min(item.w, std::min(item.h, item.d)));
  std::sort(widths.begin(), widths.end());
  const float mid = widths.empty() ? 1.f : widths[widths.size() / 2];
  return std::max(mid * 0.22f, 1e-4f);
}

std::vector<Measured> byBulk(std::vector<Measured> items) {
  std::sort(items.begin(), items.end(), [](const Measured& a, const Measured& b) {
    if (a.bulk != b.bulk) return a.bulk > b.bulk;
    return a.index < b.index;
  });
  return items;
}

std::vector<Measured> aroundCenter(const std::vector<Measured>& items) {
  const std::vector<Measured> ordered = byBulk(items);
  std::vector<Measured> placed;
  for (size_t i = 0; i < ordered.size(); i += 1) {
    if (i % 2 == 0) placed.push_back(ordered[i]);
    else placed.insert(placed.begin(), ordered[i]);
  }
  return placed;
}

void assignRow(const std::vector<Measured>& row, float anchorX, float gap, const float* y, bool writeZ, float z) {
  float width = gap * std::max(0, static_cast<int>(row.size()) - 1);
  for (const Measured& item : row) width += item.w;
  float cursor = anchorX - width / 2.f;
  for (const Measured& item : row) {
    cursor += item.w / 2.f;
    pieces[item.index].x = cursor;
    if (y) pieces[item.index].y = *y;
    if (writeZ) pieces[item.index].z = z;
    cursor += item.w / 2.f + gap;
  }
}

void arrangeForest(const std::vector<Measured>& items, bool writeZ, float z) {
  if (items.empty()) return;
  const std::vector<Measured> ordered = aroundCenter(items);
  const float gap = gapOf(items);
  const int columns = std::max(1, static_cast<int>(std::ceil(std::sqrt(static_cast<float>(ordered.size())))));
  float totalH = 0;
  int rows = 0;
  for (size_t start = 0; start < ordered.size(); start += columns) {
    float rowH = 0;
    for (size_t i = start; i < ordered.size() && i < start + columns; i += 1) rowH = std::max(rowH, ordered[i].h);
    totalH += rowH;
    rows += 1;
  }
  totalH += gap * std::max(0, rows - 1);
  float y = meanOf(items, 1) + totalH / 2.f;
  const float anchorX = meanOf(items, 0);
  for (size_t start = 0; start < ordered.size(); start += columns) {
    std::vector<Measured> row(ordered.begin() + static_cast<long>(start), ordered.begin() + static_cast<long>(std::min(ordered.size(), start + columns)));
    float rowH = 0;
    for (const Measured& item : row) rowH = std::max(rowH, item.h);
    y -= rowH / 2.f;
    const float rowY = y;
    assignRow(row, anchorX, gap, &rowY, writeZ, z);
    y -= rowH / 2.f + gap;
  }
}

void arrange(int which) {
  std::vector<Measured> items;
  for (int i = 0; i < static_cast<int>(pieces.size()); i += 1) {
    const Piece& piece = pieces[i];
    if (piece.bucket != viewMode || !piece.visible || piece.locked || !piece.mesh.ok) continue;
    const Mesh& mesh = piece.mesh;
    const float span = std::max(1e-4f, piece.scale);
    Measured item{};
    item.index = i;
    item.w = std::max(1e-4f, (mesh.maxX - mesh.minX) * span);
    item.h = std::max(1e-4f, (mesh.maxY - mesh.minY) * span);
    item.d = std::max(1e-4f, (mesh.maxZ - mesh.minZ) * span);
    item.x = piece.x;
    item.y = piece.y;
    item.z = piece.z;
    item.bulk = item.w * item.h * item.d;
    items.push_back(item);
  }
  if (items.size() < 2) return;
  if (which == 0) {
    const std::vector<Measured> ordered = aroundCenter(items);
    assignRow(ordered, meanOf(items, 0), gapOf(items), nullptr, false, 0);
    return;
  }
  if (which == 1) {
    arrangeForest(items, false, 0);
    return;
  }
  const std::vector<Measured> ordered = byBulk(items);
  const float gap = gapOf(items);
  const int layerCount = std::max(1, static_cast<int>(std::ceil(std::cbrt(static_cast<float>(ordered.size())))));
  const int per = static_cast<int>((ordered.size() + layerCount - 1) / layerCount);
  float totalD = 0;
  int layers = 0;
  for (size_t start = 0; start < ordered.size(); start += per) {
    float depth = 0;
    for (size_t i = start; i < ordered.size() && i < start + per; i += 1) depth = std::max(depth, ordered[i].d);
    totalD += depth;
    layers += 1;
  }
  totalD += gap * std::max(0, layers - 1);
  float z = meanOf(items, 2) - totalD / 2.f;
  for (size_t start = 0; start < ordered.size(); start += per) {
    std::vector<Measured> layer(ordered.begin() + static_cast<long>(start), ordered.begin() + static_cast<long>(std::min(ordered.size(), start + per)));
    float depth = 0;
    for (const Measured& item : layer) depth = std::max(depth, item.d);
    z += depth / 2.f;
    arrangeForest(layer, true, z);
    z += depth / 2.f + gap;
  }
}

void pieceMatrix(const Piece& piece, float* m) {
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

void fit() {
  bool any = false;
  float minX = 0, minY = 0, minZ = 0, maxX = 0, maxY = 0, maxZ = 0;
  for (const Piece& piece : pieces) {
    if (!piece.mesh.ok || !piece.visible || piece.bucket != viewMode) continue;
    float lx0 = piece.mesh.minX, lx1 = piece.mesh.maxX;
    float ly0 = piece.mesh.minY, ly1 = piece.mesh.maxY;
    float lz0 = piece.mesh.minZ, lz1 = piece.mesh.maxZ;
    const size_t count = piece.mesh.position.size() / 3;
    if (count >= 32) {
      std::vector<float> xs;
      std::vector<float> ys;
      std::vector<float> zs;
      const size_t step = std::max<size_t>(1, count / 2048);
      for (size_t i = 0; i < count && xs.size() < 2048; i += step) {
        xs.push_back(piece.mesh.position[i * 3]);
        ys.push_back(piece.mesh.position[i * 3 + 1]);
        zs.push_back(piece.mesh.position[i * 3 + 2]);
      }
      auto tight = [](std::vector<float>& values, float& lo, float& hi) {
        std::sort(values.begin(), values.end());
        const size_t n = values.size();
        const size_t edge = std::min(n - 1, std::max<size_t>(1, n / 20));
        const float pad = std::max(1e-4f, (values[n - 1 - edge] - values[edge]) * 0.25f);
        lo = values[edge] - pad;
        hi = values[n - 1 - edge] + pad;
      };
      float tx0, tx1, ty0, ty1, tz0, tz1;
      tight(xs, tx0, tx1);
      tight(ys, ty0, ty1);
      tight(zs, tz0, tz1);
      const float full = std::max(lx1 - lx0, std::max(ly1 - ly0, lz1 - lz0));
      const float core = std::max(tx1 - tx0, std::max(ty1 - ty0, tz1 - tz0));
      if (core > 1e-5f && full > core * 3.f) {
        lx0 = tx0;
        lx1 = tx1;
        ly0 = ty0;
        ly1 = ty1;
        lz0 = tz0;
        lz1 = tz1;
      }
    }
    float mat[16];
    pieceMatrix(piece, mat);
    const float xs[2] = {lx0, lx1};
    const float ys[2] = {ly0, ly1};
    const float zs[2] = {lz0, lz1};
    for (float x : xs) {
      for (float y : ys) {
        for (float z : zs) {
          float ox, oy, oz;
          transformPoint(mat, x, y, z, ox, oy, oz);
          if (!any) {
            minX = maxX = ox;
            minY = maxY = oy;
            minZ = maxZ = oz;
            any = true;
          } else {
            minX = std::min(minX, ox);
            minY = std::min(minY, oy);
            minZ = std::min(minZ, oz);
            maxX = std::max(maxX, ox);
            maxY = std::max(maxY, oy);
            maxZ = std::max(maxZ, oz);
          }
        }
      }
    }
  }
  if (!any) return;
  center[0] = (minX + maxX) * 0.5f;
  center[1] = (minY + maxY) * 0.5f;
  center[2] = (minZ + maxZ) * 0.5f;
  const float dx = maxX - minX;
  const float dy = maxY - minY;
  const float dz = maxZ - minZ;
  radius = std::max(0.05f, 0.5f * std::sqrt(dx * dx + dy * dy + dz * dz));
  distance = radius / std::tan(0.45f) * 1.35f;
  yaw = 0.6f;
  pitch = 0.35f;
}

void releaseGl(Piece& piece) {
  if (piece.vbo) glDeleteBuffers(1, &piece.vbo);
  if (piece.ibo) glDeleteBuffers(1, &piece.ibo);
  if (piece.vao) glDeleteVertexArrays(1, &piece.vao);
  if (piece.tex) glDeleteTextures(1, &piece.tex);
  piece.vbo = piece.ibo = piece.vao = piece.tex = 0;
  piece.ready = false;
}

GLuint lineProgram = 0;
GLint lineMvp = -1;
GLuint lineVao = 0;
GLuint lineVbo = 0;

void drawLines(const float* mvp, const std::vector<float>& packed, bool depth) {
  if (packed.size() < 12 || lineProgram == 0) return;
  if (depth) glEnable(GL_DEPTH_TEST);
  else glDisable(GL_DEPTH_TEST);
  glUseProgram(lineProgram);
  glUniformMatrix4fv(lineMvp, 1, GL_FALSE, mvp);
  glBindVertexArray(lineVao);
  glBindBuffer(GL_ARRAY_BUFFER, lineVbo);
  glBufferData(GL_ARRAY_BUFFER, static_cast<GLsizeiptr>(packed.size() * sizeof(float)), packed.data(), GL_DYNAMIC_DRAW);
  glEnableVertexAttribArray(0);
  glVertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, 6 * sizeof(float), reinterpret_cast<void*>(0));
  glEnableVertexAttribArray(1);
  glVertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, 6 * sizeof(float), reinterpret_cast<void*>(3 * sizeof(float)));
  glDrawArrays(GL_LINES, 0, static_cast<GLsizei>(packed.size() / 6));
}

void pushLine(std::vector<float>& packed, float x0, float y0, float z0, float x1, float y1, float z1, float r, float g, float b) {
  packed.insert(packed.end(), {x0, y0, z0, r, g, b, x1, y1, z1, r, g, b});
}

float gizmoLength(const Piece& piece) {
  const float span = std::max(piece.mesh.maxX - piece.mesh.minX, std::max(piece.mesh.maxY - piece.mesh.minY, piece.mesh.maxZ - piece.mesh.minZ));
  return std::max(0.35f, span * std::max(piece.scale, 1e-4f) * 0.72f);
}

void drawOverlays(const float* proj, const float* view) {
  if (lineProgram == 0) return;
  float vp[16];
  multiply(vp, proj, view);
  if (showGrid) {
    const float extent = std::max(radius * 2.2f, 1.f);
    const float step = std::max(extent / 8.f, 1e-3f);
    std::vector<float> grid;
    for (int i = -8; i <= 8; i += 1) {
      const float at = step * static_cast<float>(i);
      const float shade = i == 0 ? 0.28f : 0.16f;
      pushLine(grid, -extent, 0, at, extent, 0, at, shade, shade, shade + 0.02f);
      pushLine(grid, at, 0, -extent, at, 0, extent, shade, shade, shade + 0.02f);
    }
    drawLines(vp, grid, true);
  }
  if (selected >= 0 && selected < static_cast<int>(pieces.size())) {
    const Piece& piece = pieces[selected];
    if (piece.visible && piece.bucket == viewMode && piece.mesh.ok) {
      float model[16];
      pieceMatrix(piece, model);
      const float lx = (piece.mesh.minX + piece.mesh.maxX) * 0.5f;
      const float ly = (piece.mesh.minY + piece.mesh.maxY) * 0.5f;
      const float lz = (piece.mesh.minZ + piece.mesh.maxZ) * 0.5f;
      float origin[3];
      transformPoint(model, lx, ly, lz, origin[0], origin[1], origin[2]);
      const float len = gizmoLength(piece);
      float axes[3][3];
      for (int axis = 0; axis < 3; axis += 1) {
        float local[3] = {lx, ly, lz};
        local[axis] += len / std::max(piece.scale, 1e-4f);
        transformPoint(model, local[0], local[1], local[2], axes[axis][0], axes[axis][1], axes[axis][2]);
      }
      std::vector<float> gizmo;
      pushLine(gizmo, origin[0], origin[1], origin[2], axes[0][0], axes[0][1], axes[0][2], 0.92f, 0.32f, 0.28f);
      pushLine(gizmo, origin[0], origin[1], origin[2], axes[1][0], axes[1][1], axes[1][2], 0.45f, 0.78f, 0.38f);
      pushLine(gizmo, origin[0], origin[1], origin[2], axes[2][0], axes[2][1], axes[2][2], 0.32f, 0.55f, 0.95f);
      drawLines(vp, gizmo, false);
    }
  }
  if (showAxes) {
    float widget[16];
    identity(widget);
    widget[0] = view[0] * 0.16f;
    widget[1] = view[1] * 0.16f;
    widget[2] = view[2] * 0.16f;
    widget[4] = view[4] * 0.16f;
    widget[5] = view[5] * 0.16f;
    widget[6] = view[6] * 0.16f;
    widget[8] = view[8] * 0.16f;
    widget[9] = view[9] * 0.16f;
    widget[10] = view[10] * 0.16f;
    widget[12] = 0.72f;
    widget[13] = -0.58f;
    std::vector<float> axes;
    pushLine(axes, 0, 0, 0, 1, 0, 0, 0.92f, 0.32f, 0.28f);
    pushLine(axes, 0, 0, 0, 0, 1, 0, 0.45f, 0.78f, 0.38f);
    pushLine(axes, 0, 0, 0, 0, 0, 1, 0.32f, 0.55f, 0.95f);
    drawLines(widget, axes, false);
  }
}

bool inView(const Piece& piece) { return piece.bucket == viewMode; }

std::string fileTitle(const std::string& path) {
  const auto slash = path.find_last_of("/\\");
  std::string name = slash == std::string::npos ? path : path.substr(slash + 1);
  const auto dot = name.find_last_of('.');
  if (dot != std::string::npos && dot > 0) name = name.substr(0, dot);
  return name.empty() ? "scan" : name;
}

void thinMesh(Mesh& mesh) {
  if (budget <= 0) return;
  const uint32_t tris = static_cast<uint32_t>(mesh.indices.size() / 3);
  if (tris <= static_cast<uint32_t>(budget)) return;
  std::vector<uint32_t> next;
  next.reserve(static_cast<size_t>(budget) * 3);
  const double step = static_cast<double>(tris) / static_cast<double>(budget);
  for (int i = 0; i < budget; i += 1) {
    const size_t tri = static_cast<size_t>(i * step);
    if (tri * 3 + 2 >= mesh.indices.size()) break;
    next.push_back(mesh.indices[tri * 3]);
    next.push_back(mesh.indices[tri * 3 + 1]);
    next.push_back(mesh.indices[tri * 3 + 2]);
  }
  mesh.indices.swap(next);
  if (!mesh.note.empty()) mesh.note += " ";
  mesh.note += "Thinned to " + std::to_string(mesh.indices.size() / 3) + " triangles.";
}

void placeNew(Piece& piece) {
  if (autoGround) piece.y = -piece.mesh.minY * piece.scale;
  if (autoCenter) {
    piece.x = -((piece.mesh.minX + piece.mesh.maxX) * 0.5f) * piece.scale;
    piece.y = -((piece.mesh.minY + piece.mesh.maxY) * 0.5f) * piece.scale;
    piece.z = -((piece.mesh.minZ + piece.mesh.maxZ) * 0.5f) * piece.scale;
  }
}

void selectLastInView() {
  selected = -1;
  for (int i = static_cast<int>(pieces.size()) - 1; i >= 0; i -= 1) {
    if (inView(pieces[i])) {
      selected = i;
      return;
    }
  }
}

}  // namespace

bool engineLoad(const std::string& path, std::string& error, std::string& note, int& triangles, std::string& textureName, std::vector<uint8_t>& texture, std::string& mime) {
  Mesh loaded;
  if (!loadModelFile(path, loaded)) {
    error = loaded.error.empty() ? "Could not read that file." : loaded.error;
    return false;
  }
  std::lock_guard<std::mutex> lock(gate);
  thinMesh(loaded);
  if (viewMode == 1) {
    for (auto it = pieces.begin(); it != pieces.end();) {
      if (it->bucket == 1) {
        trash.push_back(std::move(*it));
        it = pieces.erase(it);
      } else {
        it += 1;
      }
    }
  }
  Piece piece;
  piece.mesh = std::move(loaded);
  piece.uploadMesh = true;
  piece.bucket = viewMode;
  piece.name = fileTitle(path);
  placeNew(piece);
  pieces.push_back(std::move(piece));
  selectLastInView();
  fit();
  note = pieces.back().mesh.note;
  triangles = 0;
  for (const Piece& item : pieces) {
    if (inView(item)) triangles += static_cast<int>(meshTriangles(item.mesh));
  }
  textureName = pieces.back().mesh.textureName;
  texture = pieces.back().mesh.textureBytes;
  mime = pieces.back().mesh.textureMime;
  error.clear();
  return true;
}

int engineSetTexture(const uint8_t* rgba, int width, int height) {
  if (!rgba || width <= 0 || height <= 0) return 0;
  std::lock_guard<std::mutex> lock(gate);
  if (pieces.empty()) return 0;
  Piece& piece = pieces.back();
  piece.rgba.assign(rgba, rgba + static_cast<size_t>(width) * static_cast<size_t>(height) * 4);
  piece.tw = width;
  piece.th = height;
  piece.uploadTex = true;
  if (piece.trimmed) return 0;
  const int removed = trimEmptyPadding(piece.mesh, piece.rgba.data(), width, height);
  piece.trimmed = true;
  if (removed > 0) {
    piece.uploadMesh = true;
    piece.ready = false;
  }
  return removed;
}

void engineUpload() {
  std::lock_guard<std::mutex> lock(gate);
  for (Piece& piece : trash) releaseGl(piece);
  trash.clear();
  if (program == 0) {
    const GLuint vs = compile(GL_VERTEX_SHADER, kVs);
    const GLuint fs = compile(GL_FRAGMENT_SHADER, kFs);
    program = glCreateProgram();
    glAttachShader(program, vs);
    glAttachShader(program, fs);
    glLinkProgram(program);
    glDeleteShader(vs);
    glDeleteShader(fs);
    uMvp = glGetUniformLocation(program, "uMvp");
    uHasTex = glGetUniformLocation(program, "uHasTex");
    uPoints = glGetUniformLocation(program, "uPoints");
    uPointSize = glGetUniformLocation(program, "uPointSize");
    const char* lineVs = R"(#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aCol;
uniform mat4 uMvp;
out vec3 vCol;
void main() { vCol = aCol; gl_Position = uMvp * vec4(aPos, 1.0); }
)";
    const char* lineFs = R"(#version 300 es
precision mediump float;
in vec3 vCol;
out vec4 frag;
void main() { frag = vec4(vCol, 1.0); }
)";
    const GLuint lvs = compile(GL_VERTEX_SHADER, lineVs);
    const GLuint lfs = compile(GL_FRAGMENT_SHADER, lineFs);
    lineProgram = glCreateProgram();
    glAttachShader(lineProgram, lvs);
    glAttachShader(lineProgram, lfs);
    glLinkProgram(lineProgram);
    glDeleteShader(lvs);
    glDeleteShader(lfs);
    lineMvp = glGetUniformLocation(lineProgram, "uMvp");
    glGenVertexArrays(1, &lineVao);
    glGenBuffers(1, &lineVbo);
  }
  for (Piece& piece : pieces) {
    if (piece.uploadMesh && piece.mesh.ok) {
      releaseGl(piece);
      const size_t verts = piece.mesh.position.size() / 3;
      std::vector<float> packed(verts * 12);
      for (size_t i = 0; i < verts; i += 1) {
        packed[i * 12] = piece.mesh.position[i * 3];
        packed[i * 12 + 1] = piece.mesh.position[i * 3 + 1];
        packed[i * 12 + 2] = piece.mesh.position[i * 3 + 2];
        packed[i * 12 + 3] = piece.mesh.normal[i * 3];
        packed[i * 12 + 4] = piece.mesh.normal[i * 3 + 1];
        packed[i * 12 + 5] = piece.mesh.normal[i * 3 + 2];
        packed[i * 12 + 6] = piece.mesh.hasUv ? piece.mesh.uv[i * 2] : 0;
        packed[i * 12 + 7] = piece.mesh.hasUv ? piece.mesh.uv[i * 2 + 1] : 0;
        if (piece.mesh.hasColor) {
          packed[i * 12 + 8] = piece.mesh.color[i * 4] / 255.f;
          packed[i * 12 + 9] = piece.mesh.color[i * 4 + 1] / 255.f;
          packed[i * 12 + 10] = piece.mesh.color[i * 4 + 2] / 255.f;
          packed[i * 12 + 11] = piece.mesh.color[i * 4 + 3] / 255.f;
        } else {
          packed[i * 12 + 8] = packed[i * 12 + 9] = packed[i * 12 + 10] = packed[i * 12 + 11] = 1.f;
        }
      }
      glGenVertexArrays(1, &piece.vao);
      glGenBuffers(1, &piece.vbo);
      glGenBuffers(1, &piece.ibo);
      glBindVertexArray(piece.vao);
      glBindBuffer(GL_ARRAY_BUFFER, piece.vbo);
      glBufferData(GL_ARRAY_BUFFER, static_cast<GLsizeiptr>(packed.size() * sizeof(float)), packed.data(), GL_STATIC_DRAW);
      glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, piece.ibo);
      glBufferData(GL_ELEMENT_ARRAY_BUFFER, static_cast<GLsizeiptr>(piece.mesh.indices.size() * sizeof(uint32_t)), piece.mesh.indices.data(), GL_STATIC_DRAW);
      const GLsizei stride = 12 * sizeof(float);
      glEnableVertexAttribArray(0);
      glVertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, stride, reinterpret_cast<void*>(0));
      glEnableVertexAttribArray(1);
      glVertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, stride, reinterpret_cast<void*>(3 * sizeof(float)));
      glEnableVertexAttribArray(2);
      glVertexAttribPointer(2, 2, GL_FLOAT, GL_FALSE, stride, reinterpret_cast<void*>(6 * sizeof(float)));
      glEnableVertexAttribArray(3);
      glVertexAttribPointer(3, 4, GL_FLOAT, GL_FALSE, stride, reinterpret_cast<void*>(8 * sizeof(float)));
      piece.indexCount = piece.mesh.points ? static_cast<int>(verts) : static_cast<int>(piece.mesh.indices.size());
      piece.ready = piece.indexCount > 0;
      piece.uploadMesh = false;
    }
    if (piece.uploadTex && piece.tw > 0 && piece.th > 0) {
      if (!piece.tex) glGenTextures(1, &piece.tex);
      glBindTexture(GL_TEXTURE_2D, piece.tex);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
      glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, piece.tw, piece.th, 0, GL_RGBA, GL_UNSIGNED_BYTE, piece.rgba.data());
      glGenerateMipmap(GL_TEXTURE_2D);
      piece.uploadTex = false;
    }
  }
}

void engineResize(int width, int height) {
  viewW = std::max(width, 1);
  viewH = std::max(height, 1);
  glViewport(0, 0, viewW, viewH);
}

void engineDraw() {
  std::lock_guard<std::mutex> lock(gate);
  glViewport(0, 0, viewW, viewH);
  glClearColor(0.047f, 0.055f, 0.071f, 1.f);
  glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
  if (program == 0) return;
  if (cullBack) glEnable(GL_CULL_FACE);
  else glDisable(GL_CULL_FACE);
  glEnable(GL_DEPTH_TEST);
  glUseProgram(program);
  const float aspect = static_cast<float>(viewW) / static_cast<float>(viewH);
  const float near = std::max(distance * 0.01f, 1e-4f);
  const float far = std::max(distance + radius * 8.f, near * 100.f);
  float proj[16], view[16];
  perspective(proj, 0.9f, aspect, near, far);
  const float cp = std::cos(pitch);
  const float sp = std::sin(pitch);
  const float cy = std::cos(yaw);
  const float sy = std::sin(yaw);
  lookAt(view, center[0] + distance * cp * sy, center[1] + distance * sp, center[2] + distance * cp * cy, center[0], center[1], center[2]);
  for (const Piece& piece : pieces) {
    if (!piece.ready || !piece.visible || piece.bucket != viewMode) continue;
    float model[16], mv[16], mvp[16];
    pieceMatrix(piece, model);
    multiply(mv, view, model);
    multiply(mvp, proj, mv);
    glUniformMatrix4fv(uMvp, 1, GL_FALSE, mvp);
    const bool hasTex = piece.tex && piece.tw > 0 && !piece.uploadTex;
    glUniform1i(uHasTex, hasTex ? 1 : 0);
    glUniform1i(uPoints, piece.mesh.points ? 1 : 0);
    if (piece.mesh.points) {
      const float ex = piece.mesh.maxX - piece.mesh.minX;
      const float ey = piece.mesh.maxY - piece.mesh.minY;
      const float ez = piece.mesh.maxZ - piece.mesh.minZ;
      const float diag = std::sqrt(ex * ex + ey * ey + ez * ez) * std::max(piece.scale, 1e-4f);
      const float count = std::max(1.f, static_cast<float>(piece.mesh.position.size() / 3));
      const float world = std::max(diag / std::sqrt(count) * 0.85f, diag * 0.0004f);
      const float visible = 2.f * std::max(distance, 1e-4f) * std::tan(0.45f);
      const float pixels = world / (visible / static_cast<float>(std::max(viewH, 1)));
      glUniform1f(uPointSize, std::max(1.4f, std::min(pixels, 5.f)));
      glDepthMask(GL_FALSE);
    } else {
      glUniform1f(uPointSize, 1.f);
      glDepthMask(GL_TRUE);
    }
    if (hasTex) {
      glActiveTexture(GL_TEXTURE0);
      glBindTexture(GL_TEXTURE_2D, piece.tex);
    }
    glBindVertexArray(piece.vao);
    if (piece.mesh.points) glDrawArrays(GL_POINTS, 0, piece.indexCount);
    else glDrawElements(GL_TRIANGLES, piece.indexCount, GL_UNSIGNED_INT, nullptr);
    if (piece.mesh.points) glDepthMask(GL_TRUE);
  }
  drawOverlays(proj, view);
  if (wantShot) {
    shotW = viewW;
    shotH = viewH;
    shot.assign(static_cast<size_t>(viewW) * static_cast<size_t>(viewH) * 4, 0);
    glReadPixels(0, 0, viewW, viewH, GL_RGBA, GL_UNSIGNED_BYTE, shot.data());
    wantShot = false;
    shotReady = true;
  }
}

void engineOrbit(float dx, float dy) {
  std::lock_guard<std::mutex> lock(gate);
  yaw -= dx * 0.008f;
  pitch = std::max(-1.5f, std::min(1.5f, pitch + dy * 0.008f));
}

void enginePan(float dx, float dy) {
  std::lock_guard<std::mutex> lock(gate);
  const float s = distance;
  center[0] -= std::cos(yaw) * dx * s;
  center[2] -= -std::sin(yaw) * dx * s;
  center[1] += dy * s;
}

void engineZoom(float factor) {
  std::lock_guard<std::mutex> lock(gate);
  if (!(factor > 0.f)) return;
  distance = std::max(1e-4f, std::min(distance / factor, 1e7f));
}

void engineFrame() {
  std::lock_guard<std::mutex> lock(gate);
  fit();
}

bool engineWrite(const std::string& path) {
  std::lock_guard<std::mutex> lock(gate);
  std::vector<ScenePiece> scene;
  for (const Piece& piece : pieces) {
    if (!piece.visible || piece.bucket != viewMode) continue;
    ScenePiece item;
    item.mesh = &piece.mesh;
    item.x = piece.x;
    item.y = piece.y;
    item.z = piece.z;
    item.yaw = piece.yaw;
    item.pitch = piece.pitch;
    item.roll = piece.roll;
    item.scale = piece.scale;
    item.image = piece.encoded.empty() ? nullptr : &piece.encoded;
    item.mime = piece.mime;
    item.name = piece.name;
    scene.push_back(item);
  }
  return writeSceneGlb(scene, path);
}

bool engineWriteGltf(const std::string& directory, const std::string& stem) {
  std::lock_guard<std::mutex> lock(gate);
  std::vector<ScenePiece> scene;
  for (const Piece& piece : pieces) {
    if (!piece.visible || piece.bucket != viewMode) continue;
    ScenePiece item;
    item.mesh = &piece.mesh;
    item.x = piece.x;
    item.y = piece.y;
    item.z = piece.z;
    item.yaw = piece.yaw;
    item.pitch = piece.pitch;
    item.roll = piece.roll;
    item.scale = piece.scale;
    item.image = piece.encoded.empty() ? nullptr : &piece.encoded;
    item.mime = piece.mime;
    item.name = piece.name;
    scene.push_back(item);
  }
  return writeSceneGltf(scene, directory, stem);
}

bool engineWriteObj(const std::string& directory, const std::string& stem) {
  std::lock_guard<std::mutex> lock(gate);
  std::vector<ScenePiece> scene;
  for (const Piece& piece : pieces) {
    if (!piece.visible || piece.bucket != viewMode) continue;
    ScenePiece item;
    item.mesh = &piece.mesh;
    item.x = piece.x;
    item.y = piece.y;
    item.z = piece.z;
    item.yaw = piece.yaw;
    item.pitch = piece.pitch;
    item.roll = piece.roll;
    item.scale = piece.scale;
    item.image = piece.encoded.empty() ? nullptr : &piece.encoded;
    item.mime = piece.mime;
    item.name = piece.name;
    scene.push_back(item);
  }
  return writeSceneObj(scene, directory, stem);
}

std::string engineWriteWeb(const std::string& path) {
  struct Owned {
    Mesh mesh;
    std::vector<uint8_t> rgba;
    int tw = 0;
    int th = 0;
    std::vector<uint8_t> image;
    std::string mime;
    std::string name;
    float x = 0, y = 0, z = 0, yaw = 0, pitch = 0, roll = 0, scale = 1;
  };
  std::vector<Owned> owned;
  {
    std::lock_guard<std::mutex> lock(gate);
    for (const Piece& piece : pieces) {
      if (!piece.visible || piece.bucket != viewMode || !piece.mesh.ok) continue;
      Owned copy;
      copy.mesh = piece.mesh;
      copy.rgba = piece.rgba;
      copy.tw = piece.tw;
      copy.th = piece.th;
      copy.image = piece.encoded;
      copy.mime = piece.mime;
      copy.name = piece.name;
      copy.x = piece.x;
      copy.y = piece.y;
      copy.z = piece.z;
      copy.yaw = piece.yaw;
      copy.pitch = piece.pitch;
      copy.roll = piece.roll;
      copy.scale = piece.scale;
      owned.push_back(std::move(copy));
    }
  }
  if (owned.empty()) return {};
  uint64_t triBefore = 0;
  uint64_t pointBefore = 0;
  for (const Owned& item : owned) {
    if (item.mesh.points) pointBefore += item.mesh.position.size() / 3;
    else triBefore += item.mesh.indices.size() / 3;
  }
  if (triBefore > 1000000) {
    for (Owned& item : owned) {
      if (item.mesh.points) continue;
      const uint64_t tris = item.mesh.indices.size() / 3;
      const int budget = std::max(1, static_cast<int>(tris * 1000000 / triBefore));
      thinTriangles(item.mesh, budget);
    }
  }
  if (pointBefore > 1000000) {
    for (Owned& item : owned) {
      if (!item.mesh.points) continue;
      const uint64_t count = item.mesh.position.size() / 3;
      const int budget = std::max(1, static_cast<int>(count * 1000000 / pointBefore));
      thinPoints(item.mesh, budget);
    }
  }
  uint64_t triAfter = 0;
  uint64_t pointAfter = 0;
  for (Owned& item : owned) {
    compactMesh(item.mesh);
    if (item.mesh.points) pointAfter += item.mesh.position.size() / 3;
    else triAfter += item.mesh.indices.size() / 3;
    if (item.tw > 1 && item.th > 1 && item.rgba.size() >= static_cast<size_t>(item.tw) * item.th * 4) {
      std::vector<uint8_t> scaled;
      int dw = 0, dh = 0;
      downscaleRgba(item.rgba.data(), item.tw, item.th, 2048, scaled, dw, dh);
      std::vector<uint8_t> png;
      if (encodePng(scaled.data(), dw, dh, png)) {
        item.image = std::move(png);
        item.mime = "image/png";
      }
    }
  }
  std::vector<ScenePiece> scene;
  for (const Owned& item : owned) {
    if (item.mesh.indices.empty() && !item.mesh.points) continue;
    ScenePiece piece;
    piece.mesh = &item.mesh;
    piece.x = item.x;
    piece.y = item.y;
    piece.z = item.z;
    piece.yaw = item.yaw;
    piece.pitch = item.pitch;
    piece.roll = item.roll;
    piece.scale = item.scale;
    piece.image = item.image.empty() ? nullptr : &item.image;
    piece.mime = item.mime;
    piece.name = item.name;
    scene.push_back(piece);
  }
  int compressed = 0;
  if (!writeSceneGlb(scene, path, true, &compressed)) return {};
  std::ostringstream note;
  if (triBefore > triAfter) note << "Thinned from " << triBefore << " to " << triAfter << " triangles. ";
  else if (triAfter > 0) note << "Already under 1 million triangles (" << triAfter << "). ";
  if (pointBefore > pointAfter) note << "Thinned from " << pointBefore << " to " << pointAfter << " points. ";
  else if (pointAfter > 0) note << "Point cloud, " << pointAfter << " points. ";
  note << "Textures capped at 2048. ";
  note << (compressed > 0 ? "Meshopt compressed the geometry. " : "Meshopt did not shrink this file, so the geometry stays uncompressed. ");
  note << "The scene in Kiln is unchanged.";
  return note.str();
}

void engineClear() {
  std::lock_guard<std::mutex> lock(gate);
  for (auto it = pieces.begin(); it != pieces.end();) {
    if (it->bucket != viewMode) {
      it += 1;
      continue;
    }
    releaseGl(*it);
    it = pieces.erase(it);
  }
  selectLastInView();
}

int engineCount() {
  std::lock_guard<std::mutex> lock(gate);
  return static_cast<int>(pieces.size());
}

void engineCompose(int which) {
  std::lock_guard<std::mutex> lock(gate);
  style = ((which % 3) + 3) % 3;
  arrange(style);
  fit();
}

bool engineEnhance(int scale, const std::string& weightsPath, std::string& error) {
  std::vector<std::pair<int, std::vector<uint8_t>>> jobs;
  std::vector<std::pair<int, int>> sizes;
  {
    std::lock_guard<std::mutex> lock(gate);
    for (int i = 0; i < static_cast<int>(pieces.size()); i += 1) {
      if (pieces[i].bucket == viewMode && pieces[i].tw > 1 && pieces[i].th > 1 && !pieces[i].rgba.empty()) {
        jobs.emplace_back(i, pieces[i].rgba);
        sizes.emplace_back(pieces[i].tw, pieces[i].th);
      }
    }
  }
  if (jobs.empty()) {
    error = "None of the models has a photo texture to enhance.";
    return false;
  }
  progress = 0;
  for (size_t job = 0; job < jobs.size(); job += 1) {
    std::vector<uint8_t> out;
    int w = 0, h = 0;
    const size_t total = jobs.size();
    const auto report = [job, total](float amount, const char*) {
      progress = (static_cast<float>(job) + amount) / static_cast<float>(total);
      std::lock_guard<std::mutex> lock(progressGate);
      detail = "Enhancing " + std::to_string(job + 1) + " of " + std::to_string(total);
    };
    if (!enhanceRgb(jobs[job].second.data(), sizes[job].first, sizes[job].second, scale, weightsPath, out, w, h, error, report)) return false;
    std::lock_guard<std::mutex> lock(gate);
    Piece& piece = pieces[jobs[job].first];
    piece.rgba = std::move(out);
    piece.tw = w;
    piece.th = h;
    piece.encoded.clear();
    piece.uploadTex = true;
  }
  progress = 1;
  {
    std::lock_guard<std::mutex> lock(progressGate);
    detail = "Enhanced";
  }
  return true;
}

float engineProgress() { return progress.load(); }

std::string engineDetail() {
  std::lock_guard<std::mutex> lock(progressGate);
  return detail;
}

int engineWidth(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return 0;
  return pieces[index].tw;
}

int engineHeight(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return 0;
  return pieces[index].th;
}

std::vector<uint8_t> engineRgba(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return {};
  return pieces[index].rgba;
}

void engineSetEncoded(int index, const uint8_t* bytes, size_t size, const std::string& mime) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size()) || !bytes || size == 0) return;
  pieces[index].encoded.assign(bytes, bytes + size);
  pieces[index].mime = mime;
}

int engineTriangles() {
  std::lock_guard<std::mutex> lock(gate);
  int total = 0;
  for (const Piece& piece : pieces) {
    if (inView(piece)) total += static_cast<int>(meshTriangles(piece.mesh));
  }
  return total;
}

int enginePoints() {
  std::lock_guard<std::mutex> lock(gate);
  int total = 0;
  for (const Piece& piece : pieces) {
    if (inView(piece) && piece.mesh.points) total += static_cast<int>(piece.mesh.position.size() / 3);
  }
  return total;
}

namespace {
void currentCamera(float* proj, float* view) {
  const float aspect = static_cast<float>(viewW) / static_cast<float>(viewH);
  const float near = std::max(distance * 0.01f, 1e-4f);
  const float far = std::max(distance + radius * 8.f, near * 100.f);
  perspective(proj, 0.9f, aspect, near, far);
  const float cp = std::cos(pitch);
  const float sp = std::sin(pitch);
  const float cy = std::cos(yaw);
  const float sy = std::sin(yaw);
  lookAt(view, center[0] + distance * cp * sy, center[1] + distance * sp, center[2] + distance * cp * cy, center[0], center[1], center[2]);
}

bool project(const float* mvp, float x, float y, float z, float& sx, float& sy) {
  const float cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
  const float cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
  const float cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
  if (std::fabs(cw) < 1e-5f) return false;
  sx = (cx / cw * 0.5f + 0.5f) * static_cast<float>(viewW);
  sy = (1.f - (cy / cw * 0.5f + 0.5f)) * static_cast<float>(viewH);
  return true;
}

float segmentDistance(float px, float py, float ax, float ay, float bx, float by) {
  const float abx = bx - ax;
  const float aby = by - ay;
  const float len = abx * abx + aby * aby;
  float t = len < 1e-6f ? 0.f : ((px - ax) * abx + (py - ay) * aby) / len;
  t = std::max(0.f, std::min(1.f, t));
  const float dx = px - (ax + abx * t);
  const float dy = py - (ay + aby * t);
  return std::sqrt(dx * dx + dy * dy);
}

bool modelMvp(const Piece& piece, float* mvp) {
  float proj[16], view[16], model[16], mv[16];
  currentCamera(proj, view);
  pieceMatrix(piece, model);
  multiply(mv, view, model);
  multiply(mvp, proj, mv);
  return true;
}

bool screenBox(const Piece& piece, float& minX, float& minY, float& maxX, float& maxY) {
  float mvp[16];
  modelMvp(piece, mvp);
  bool any = false;
  const float xs[2] = {piece.mesh.minX, piece.mesh.maxX};
  const float ys[2] = {piece.mesh.minY, piece.mesh.maxY};
  const float zs[2] = {piece.mesh.minZ, piece.mesh.maxZ};
  for (float x : xs) {
    for (float y : ys) {
      for (float z : zs) {
        float sx, sy;
        if (!project(mvp, x, y, z, sx, sy)) continue;
        if (!any) {
          minX = maxX = sx;
          minY = maxY = sy;
          any = true;
        } else {
          minX = std::min(minX, sx);
          minY = std::min(minY, sy);
          maxX = std::max(maxX, sx);
          maxY = std::max(maxY, sy);
        }
      }
    }
  }
  return any;
}

void mapTouch(float& x, float& y, float viewWidth, float viewHeight) {
  if (viewW > 0 && viewWidth > 1.f) x *= static_cast<float>(viewW) / viewWidth;
  if (viewH > 0 && viewHeight > 1.f) y *= static_cast<float>(viewH) / viewHeight;
}

Piece* selectedPiece() {
  if (selected < 0 || selected >= static_cast<int>(pieces.size())) return nullptr;
  Piece& piece = pieces[selected];
  if (!inView(piece)) return nullptr;
  return &piece;
}
}  // namespace

void engineGrabShot() {
  std::lock_guard<std::mutex> lock(gate);
  wantShot = true;
  shotReady = false;
}

std::vector<uint8_t> engineTakeShot(int& width, int& height) {
  std::lock_guard<std::mutex> lock(gate);
  width = 0;
  height = 0;
  if (!shotReady) return {};
  width = shotW;
  height = shotH;
  shotReady = false;
  return std::move(shot);
}

void engineSetMode(int mode) {
  std::lock_guard<std::mutex> lock(gate);
  viewMode = mode == 1 ? 1 : 0;
  selectLastInView();
  fit();
}

int engineMode() {
  std::lock_guard<std::mutex> lock(gate);
  return viewMode;
}

void engineSetBudget(int triangles) {
  std::lock_guard<std::mutex> lock(gate);
  budget = std::max(0, triangles);
}

void engineSetFlags(bool ground, bool center, bool cull, bool low) {
  std::lock_guard<std::mutex> lock(gate);
  autoGround = ground;
  autoCenter = center && !ground;
  cullBack = cull;
  lowMemory = low;
}

bool engineComposeNext(std::string& name) {
  std::lock_guard<std::mutex> lock(gate);
  int eligible = 0;
  for (const Piece& piece : pieces) {
    if (inView(piece) && piece.visible && !piece.locked && piece.mesh.ok) eligible += 1;
  }
  if (eligible < 2) return false;
  const char* names[] = {"Garden", "Forest", "Multiverse"};
  name = names[style];
  arrange(style);
  style = (style + 1) % 3;
  fit();
  return true;
}

void engineAddSamples() {
  std::vector<Mesh> meshes;
  std::vector<std::string> names;
  makeSampleMeshes(meshes, names, viewMode == 1);
  std::lock_guard<std::mutex> lock(gate);
  if (viewMode == 1) {
    for (auto it = pieces.begin(); it != pieces.end();) {
      if (it->bucket == 1) {
        trash.push_back(std::move(*it));
        it = pieces.erase(it);
      } else {
        it += 1;
      }
    }
  }
  for (size_t i = 0; i < meshes.size(); i += 1) {
    Piece piece;
    piece.mesh = std::move(meshes[i]);
    piece.name = i < names.size() ? names[i] : "Fragment";
    piece.bucket = viewMode;
    piece.uploadMesh = true;
    placeNew(piece);
    pieces.push_back(std::move(piece));
  }
  selectLastInView();
  fit();
}

int engineViewCount() {
  std::lock_guard<std::mutex> lock(gate);
  int count = 0;
  for (const Piece& piece : pieces)
    if (inView(piece)) count += 1;
  return count;
}

int engineViewIndex(int nth) {
  std::lock_guard<std::mutex> lock(gate);
  int seen = 0;
  for (int i = 0; i < static_cast<int>(pieces.size()); i += 1) {
    if (!inView(pieces[i])) continue;
    if (seen == nth) return i;
    seen += 1;
  }
  return -1;
}

std::string engineCard(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size()) || !inView(pieces[index])) return {};
  const Piece& piece = pieces[index];
  std::string name = piece.name;
  for (char& ch : name) {
    if (ch == '\t' || ch == '\n') ch = ' ';
  }
  std::ostringstream out;
  out << name << '\t' << meshTriangles(piece.mesh) << '\t' << (piece.visible ? 1 : 0) << '\t' << (piece.locked ? 1 : 0) << '\t'
      << (piece.mesh.points ? piece.mesh.position.size() / 3 : 0);
  return out.str();
}

void engineSelect(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size()) || !inView(pieces[index])) return;
  selected = index;
}

int engineSelected() {
  std::lock_guard<std::mutex> lock(gate);
  return selected;
}

void engineSetVisible(int index, bool visible) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return;
  pieces[index].visible = visible;
}

void engineSetLocked(int index, bool locked) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return;
  pieces[index].locked = locked;
}

void engineShowAll(bool visible) {
  std::lock_guard<std::mutex> lock(gate);
  for (Piece& piece : pieces)
    if (inView(piece)) piece.visible = visible;
}

void engineRemove(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return;
  releaseGl(pieces[index]);
  pieces.erase(pieces.begin() + index);
  if (selected == index) selectLastInView();
  else if (selected > index) selected -= 1;
}

void engineDuplicate(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size()) || !inView(pieces[index])) return;
  Piece copy = pieces[index];
  copy.vao = copy.vbo = copy.ibo = copy.tex = 0;
  copy.ready = false;
  copy.uploadMesh = true;
  copy.uploadTex = !copy.rgba.empty();
  copy.locked = false;
  copy.name += " copy";
  copy.x += std::max(0.25f, (copy.mesh.maxX - copy.mesh.minX) * std::max(copy.scale, 1e-4f) * 0.35f);
  pieces.push_back(std::move(copy));
  selected = static_cast<int>(pieces.size()) - 1;
}

void engineCenter(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size()) || pieces[index].locked) return;
  Piece& piece = pieces[index];
  piece.x = -((piece.mesh.minX + piece.mesh.maxX) * 0.5f) * piece.scale;
  piece.y = -((piece.mesh.minY + piece.mesh.maxY) * 0.5f) * piece.scale;
  piece.z = -((piece.mesh.minZ + piece.mesh.maxZ) * 0.5f) * piece.scale;
}

void engineGround(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size()) || pieces[index].locked) return;
  pieces[index].y = -pieces[index].mesh.minY * pieces[index].scale;
}

void engineReset(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size()) || pieces[index].locked) return;
  Piece& piece = pieces[index];
  piece.x = piece.y = piece.z = 0;
  piece.yaw = piece.pitch = piece.roll = 0;
  piece.scale = 1;
}

void engineFixNormals(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return;
  computeNormals(pieces[index].mesh);
  pieces[index].uploadMesh = true;
  pieces[index].ready = false;
}

int engineTrim(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return 0;
  Piece& piece = pieces[index];
  if (piece.rgba.empty() || piece.tw <= 0 || piece.th <= 0) return 0;
  const int removed = trimEmptyPadding(piece.mesh, piece.rgba.data(), piece.tw, piece.th, true);
  if (removed > 0) {
    piece.uploadMesh = true;
    piece.ready = false;
  }
  return removed;
}

void engineScaleTo(int index, float meters) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size()) || pieces[index].locked || !(meters > 0.f)) return;
  Piece& piece = pieces[index];
  const float longest = std::max(piece.mesh.maxX - piece.mesh.minX, std::max(piece.mesh.maxY - piece.mesh.minY, piece.mesh.maxZ - piece.mesh.minZ));
  if (longest < 1e-8f) return;
  piece.scale = meters / longest;
}

void engineSetPose(int index, float x, float y, float z, float yawDeg, float pitchDeg, float rollDeg, float scale) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size()) || pieces[index].locked) return;
  Piece& piece = pieces[index];
  piece.x = x;
  piece.y = y;
  piece.z = z;
  const float deg = 0.0174532925f;
  piece.yaw = yawDeg * deg;
  piece.pitch = pitchDeg * deg;
  piece.roll = rollDeg * deg;
  if (scale != 0.f && std::isfinite(scale)) piece.scale = scale;
}

std::string enginePose(int index) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return {};
  const Piece& piece = pieces[index];
  const float longest = std::max(piece.mesh.maxX - piece.mesh.minX, std::max(piece.mesh.maxY - piece.mesh.minY, piece.mesh.maxZ - piece.mesh.minZ)) * std::max(piece.scale, 0.f);
  std::ostringstream out;
  out.setf(std::ios::fixed);
  out.precision(4);
  const float deg = 57.2957795f;
  out << piece.x << ' ' << piece.y << ' ' << piece.z << ' ' << piece.yaw * deg << ' ' << piece.pitch * deg << ' ' << piece.roll * deg << ' ' << piece.scale << ' ' << longest;
  return out.str();
}

void engineRename(int index, const std::string& name) {
  std::lock_guard<std::mutex> lock(gate);
  if (index < 0 || index >= static_cast<int>(pieces.size())) return;
  pieces[index].name = name;
}

bool engineBeginDrag(float x, float y, float viewWidth, float viewHeight) {
  std::lock_guard<std::mutex> lock(gate);
  dragOn = false;
  dragScaleX = 1;
  dragScaleY = 1;
  mapTouch(x, y, viewWidth, viewHeight);
  if (viewWidth > 1.f && viewW > 0) dragScaleX = static_cast<float>(viewW) / viewWidth;
  if (viewHeight > 1.f && viewH > 0) dragScaleY = static_cast<float>(viewH) / viewHeight;
  Piece* piece = selectedPiece();
  if (!piece || piece->locked || !piece->mesh.ok) return false;
  float mvp[16];
  modelMvp(*piece, mvp);
  const float lx = (piece->mesh.minX + piece->mesh.maxX) * 0.5f;
  const float ly = (piece->mesh.minY + piece->mesh.maxY) * 0.5f;
  const float lz = (piece->mesh.minZ + piece->mesh.maxZ) * 0.5f;
  float osx = 0, osy = 0;
  const bool originOnScreen = project(mvp, lx, ly, lz, osx, osy);
  const float len = gizmoLength(*piece);
  const float slop = std::max(72.f, std::min(static_cast<float>(viewW), static_cast<float>(viewH)) * 0.07f);
  float best = slop;
  int axis = -1;
  if (originOnScreen) {
    for (int i = 0; i < 3; i += 1) {
      float local[3] = {lx, ly, lz};
      local[i] += len / std::max(piece->scale, 1e-4f);
      float sx, sy;
      if (!project(mvp, local[0], local[1], local[2], sx, sy)) continue;
      const float dist = segmentDistance(x, y, osx, osy, sx, sy);
      if (dist < best) {
        best = dist;
        axis = i;
      }
    }
  }
  bool onModel = axis >= 0;
  if (!onModel) {
    float minX, minY, maxX, maxY;
    if (screenBox(*piece, minX, minY, maxX, maxY)) {
      const float pad = slop * 0.45f;
      onModel = x >= minX - pad && x <= maxX + pad && y >= minY - pad && y <= maxY + pad;
    }
  }
  if (!onModel) dragAxis = -1;
  else dragAxis = axis;
  dragOn = true;
  dragX = x;
  dragY = y;
  return true;
}

void engineDrag(float x, float y) {
  std::lock_guard<std::mutex> lock(gate);
  Piece* piece = selectedPiece();
  if (!dragOn || !piece || piece->locked) return;
  x *= dragScaleX;
  y *= dragScaleY;
  const float dx = x - dragX;
  const float dy = y - dragY;
  dragX = x;
  dragY = y;
  if (tool == 2) {
    piece->scale = std::max(1e-4f, piece->scale * std::exp(-dy * 0.007f));
    return;
  }
  if (tool == 1) {
    const float angle = dx * 0.01f;
    if (dragAxis == 0) piece->pitch += angle;
    else if (dragAxis == 1) piece->yaw += angle;
    else if (dragAxis == 2) piece->roll += angle;
    else {
      piece->yaw += dx * 0.008f;
      piece->pitch = std::max(-3.14f, std::min(3.14f, piece->pitch + dy * 0.008f));
    }
    return;
  }
  const float visible = 2.f * std::max(distance, 1e-4f) * std::tan(0.45f);
  const float perPixel = visible / static_cast<float>(std::max(viewH, 1));
  if (dragAxis >= 0) {
    float mvp[16];
    modelMvp(*piece, mvp);
    const float lx = (piece->mesh.minX + piece->mesh.maxX) * 0.5f;
    const float ly = (piece->mesh.minY + piece->mesh.maxY) * 0.5f;
    const float lz = (piece->mesh.minZ + piece->mesh.maxZ) * 0.5f;
    float osx, osy, sx, sy;
    float local[3] = {lx, ly, lz};
    const float len = gizmoLength(*piece);
    local[dragAxis] += len / std::max(piece->scale, 1e-4f);
    if (project(mvp, lx, ly, lz, osx, osy) && project(mvp, local[0], local[1], local[2], sx, sy)) {
      const float adx = sx - osx;
      const float ady = sy - osy;
      const float alen = std::sqrt(adx * adx + ady * ady);
      if (alen >= 8.f) {
        const float along = (dx * adx + dy * ady) / alen;
        float model[16];
        pieceMatrix(*piece, model);
        float ax = model[dragAxis * 4];
        float ay = model[dragAxis * 4 + 1];
        float az = model[dragAxis * 4 + 2];
        const float axisLen = std::sqrt(ax * ax + ay * ay + az * az);
        if (axisLen >= 1e-6f) {
          const float world = len * (along / alen);
          piece->x += ax / axisLen * world;
          piece->y += ay / axisLen * world;
          piece->z += az / axisLen * world;
          return;
        }
      }
    }
  }
  float view[16], proj[16];
  currentCamera(proj, view);
  piece->x += (view[0] * dx - view[1] * dy) * perPixel;
  piece->y += (view[4] * dx - view[5] * dy) * perPixel;
  piece->z += (view[8] * dx - view[9] * dy) * perPixel;
}

void engineSetTool(int next) {
  std::lock_guard<std::mutex> lock(gate);
  tool = ((next % 3) + 3) % 3;
}

void engineSetGrid(bool on) {
  std::lock_guard<std::mutex> lock(gate);
  showGrid = on;
}

void engineSetAxes(bool on) {
  std::lock_guard<std::mutex> lock(gate);
  showAxes = on;
}

bool engineGrid() {
  std::lock_guard<std::mutex> lock(gate);
  return showGrid;
}

bool engineAxes() {
  std::lock_guard<std::mutex> lock(gate);
  return showAxes;
}

int engineVisibleCount() {
  std::lock_guard<std::mutex> lock(gate);
  int count = 0;
  for (const Piece& piece : pieces)
    if (inView(piece) && piece.visible) count += 1;
  return count;
}

long engineBytes() {
  std::lock_guard<std::mutex> lock(gate);
  long total = 0;
  for (const Piece& piece : pieces) {
    if (!inView(piece)) continue;
    total += static_cast<long>(piece.mesh.position.size() * sizeof(float));
    total += static_cast<long>(piece.mesh.indices.size() * sizeof(uint32_t));
    total += static_cast<long>(piece.rgba.size() + piece.encoded.size());
  }
  return total;
}

