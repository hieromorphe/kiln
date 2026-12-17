#include "trim.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace {

constexpr int kRasterMax = 768;
constexpr float kFillerShare = 0.06f;
constexpr float kFillerCap = 0.5f;
constexpr int kVeryFlat = 3;
constexpr int kDetailDilate = 8;
constexpr int kPadErode = 2;

struct Raster {
  std::vector<uint8_t> data;
  int w = 0;
  int h = 0;
  std::vector<uint8_t> mask;
};

void downsample(const uint8_t* src, int sw, int sh, Raster& raster) {
  const float scale = std::min(1.f, static_cast<float>(kRasterMax) / static_cast<float>(std::max(sw, sh)));
  raster.w = std::max(1, static_cast<int>(std::lround(static_cast<float>(sw) * scale)));
  raster.h = std::max(1, static_cast<int>(std::lround(static_cast<float>(sh) * scale)));
  raster.data.assign(static_cast<size_t>(raster.w) * static_cast<size_t>(raster.h) * 4, 0);
  for (int y = 0; y < raster.h; y += 1) {
    const int y0 = y * sh / raster.h;
    const int y1 = std::max(y0 + 1, (y + 1) * sh / raster.h);
    for (int x = 0; x < raster.w; x += 1) {
      const int x0 = x * sw / raster.w;
      const int x1 = std::max(x0 + 1, (x + 1) * sw / raster.w);
      uint32_t r = 0, g = 0, b = 0, a = 0, n = 0;
      for (int yy = y0; yy < y1; yy += 1) {
        for (int xx = x0; xx < x1; xx += 1) {
          const uint8_t* p = src + (static_cast<size_t>(yy) * static_cast<size_t>(sw) + xx) * 4;
          r += p[0];
          g += p[1];
          b += p[2];
          a += p[3];
          n += 1;
        }
      }
      uint8_t* o = raster.data.data() + (static_cast<size_t>(y) * raster.w + x) * 4;
      o[0] = static_cast<uint8_t>(r / n);
      o[1] = static_cast<uint8_t>(g / n);
      o[2] = static_cast<uint8_t>(b / n);
      o[3] = static_cast<uint8_t>(a / n);
    }
  }
}

int neighborDelta(const std::vector<uint8_t>& data, int w, int h, int x, int y) {
  const size_t index = (static_cast<size_t>(y) * w + x) * 4;
  const int r = data[index];
  const int g = data[index + 1];
  const int b = data[index + 2];
  int acc = 0;
  int n = 0;
  for (int dy = -1; dy <= 1; dy += 1) {
    for (int dx = -1; dx <= 1; dx += 1) {
      if (dx == 0 && dy == 0) continue;
      const int xx = x + dx;
      const int yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const size_t neighbor = (static_cast<size_t>(yy) * w + xx) * 4;
      acc += std::abs(data[neighbor] - r) + std::abs(data[neighbor + 1] - g) + std::abs(data[neighbor + 2] - b);
      n += 1;
    }
  }
  if (n == 0) return 255;
  return acc / n;
}

std::vector<uint8_t> grow(const std::vector<uint8_t>& src, int w, int h, int radius, bool dilate) {
  std::vector<uint8_t> cur = src;
  std::vector<uint8_t> next(src.size());
  for (int step = 0; step < radius; step += 1) {
    for (int y = 0; y < h; y += 1) {
      for (int x = 0; x < w; x += 1) {
        const size_t i = static_cast<size_t>(y) * w + x;
        bool hit = cur[i] != 0;
        if (dilate && !hit) {
          for (int dy = -1; dy <= 1 && !hit; dy += 1) {
            for (int dx = -1; dx <= 1; dx += 1) {
              const int xx = x + dx;
              const int yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
              if (cur[static_cast<size_t>(yy) * w + xx]) {
                hit = true;
                break;
              }
            }
          }
        }
        if (!dilate) {
          hit = cur[i] != 0;
          if (hit) {
            for (int dy = -1; dy <= 1 && hit; dy += 1) {
              for (int dx = -1; dx <= 1; dx += 1) {
                if (dx == 0 && dy == 0) continue;
                const int xx = x + dx;
                const int yy = y + dy;
                if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
                if (!cur[static_cast<size_t>(yy) * w + xx]) {
                  hit = false;
                  break;
                }
              }
            }
          }
        }
        next[i] = hit ? 1 : 0;
      }
    }
    cur.swap(next);
  }
  return cur;
}

void buildMask(Raster& raster) {
  const int w = raster.w;
  const int h = raster.h;
  const int count = w * h;
  const int bins = 32 * 32 * 32;
  std::vector<uint32_t> counts(bins), sumR(bins), sumG(bins), sumB(bins);
  int flat = 0;
  for (int y = 0; y < h; y += 1) {
    for (int x = 0; x < w; x += 1) {
      const size_t index = (static_cast<size_t>(y) * w + x) * 4;
      if (raster.data[index + 3] < 128) continue;
      if (neighborDelta(raster.data, w, h, x, y) > 24) continue;
      const int r = raster.data[index];
      const int g = raster.data[index + 1];
      const int b = raster.data[index + 2];
      const int key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      counts[key] += 1;
      sumR[key] += r;
      sumG[key] += g;
      sumB[key] += b;
      flat += 1;
    }
  }
  uint32_t best = 0;
  int bestKey = -1;
  for (int key = 0; key < bins; key += 1) {
    if (counts[key] > best) {
      best = counts[key];
      bestKey = key;
    }
  }
  int fr = 0, fg = 0, fb = 0;
  bool fillerOk = false;
  if (bestKey >= 0 && best >= static_cast<uint32_t>(count * kFillerShare) && (flat == 0 || best >= static_cast<uint32_t>(flat * 0.34f))) {
    fr = static_cast<int>(sumR[bestKey] / best);
    fg = static_cast<int>(sumG[bestKey] / best);
    fb = static_cast<int>(sumB[bestKey] / best);
    const int chroma = std::max(fr, std::max(fg, fb)) - std::min(fr, std::min(fg, fb));
    fillerOk = chroma <= 14;
  }
  std::vector<uint8_t> candidate(count), detail(count);
  for (int y = 0; y < h; y += 1) {
    for (int x = 0; x < w; x += 1) {
      const size_t index = (static_cast<size_t>(y) * w + x) * 4;
      const size_t slot = static_cast<size_t>(y) * w + x;
      bool pad = raster.data[index + 3] < 8;
      if (!pad && fillerOk) {
        pad = std::abs(raster.data[index] - fr) <= 6 && std::abs(raster.data[index + 1] - fg) <= 6 && std::abs(raster.data[index + 2] - fb) <= 6 &&
              neighborDelta(raster.data, w, h, x, y) <= kVeryFlat;
      }
      candidate[slot] = pad ? 1 : 0;
      detail[slot] = pad ? 0 : 1;
    }
  }
  detail = grow(detail, w, h, kDetailDilate, true);
  std::vector<uint8_t> pad(count);
  std::vector<int> queue;
  auto push = [&](int x, int y) {
    const size_t slot = static_cast<size_t>(y) * w + x;
    if (pad[slot] || !candidate[slot] || detail[slot]) return;
    pad[slot] = 1;
    queue.push_back(static_cast<int>(slot));
  };
  for (int x = 0; x < w; x += 1) {
    push(x, 0);
    if (h > 1) push(x, h - 1);
  }
  for (int y = 0; y < h; y += 1) {
    push(0, y);
    if (w > 1) push(w - 1, y);
  }
  for (size_t cursor = 0; cursor < queue.size(); cursor += 1) {
    const int slot = queue[cursor];
    const int x = slot % w;
    const int y = slot / w;
    if (x > 0) push(x - 1, y);
    if (x + 1 < w) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < h) push(x, y + 1);
  }
  raster.mask = grow(pad, w, h, kPadErode, false);
}

bool sampleMask(const Raster& raster, float u, float v, int& alpha) {
  if (!std::isfinite(u) || !std::isfinite(v)) return false;
  u = std::min(1.f - 1e-6f, std::max(0.f, u));
  v = std::min(1.f - 1e-6f, std::max(0.f, v));
  const int x = std::min(raster.w - 1, static_cast<int>(u * static_cast<float>(raster.w)));
  const int y = std::min(raster.h - 1, static_cast<int>(v * static_cast<float>(raster.h)));
  const size_t slot = static_cast<size_t>(y) * raster.w + x;
  if (slot >= raster.mask.size() || !raster.mask[slot]) return false;
  alpha = raster.data[slot * 4 + 3];
  return true;
}

}  // namespace

int trimEmptyPadding(Mesh& mesh, const uint8_t* rgba, int width, int height, bool force) {
  if (!rgba || width < 2 || height < 2 || !mesh.hasUv || mesh.indices.size() < 3 || mesh.uv.size() < 6) return 0;
  const uint32_t verts = static_cast<uint32_t>(mesh.position.size() / 3);
  const uint32_t triangles = static_cast<uint32_t>(mesh.indices.size() / 3);
  if (verts == 0 || triangles == 0) return 0;

  Raster raster;
  downsample(rgba, width, height, raster);
  buildMask(raster);
  bool any = false;
  for (uint8_t bit : raster.mask) {
    if (bit) {
      any = true;
      break;
    }
  }
  if (!any) return 0;

  std::vector<uint8_t> reason(triangles, 0);
  for (uint32_t tri = 0; tri < triangles; tri += 1) {
    const uint32_t i0 = mesh.indices[tri * 3];
    const uint32_t i1 = mesh.indices[tri * 3 + 1];
    const uint32_t i2 = mesh.indices[tri * 3 + 2];
    if (i0 >= verts || i1 >= verts || i2 >= verts) continue;
    const float u0 = mesh.uv[i0 * 2], v0 = mesh.uv[i0 * 2 + 1];
    const float u1 = mesh.uv[i1 * 2], v1 = mesh.uv[i1 * 2 + 1];
    const float u2 = mesh.uv[i2 * 2], v2 = mesh.uv[i2 * 2 + 1];
    const float area = (u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0);
    if (std::fabs(area) < 1e-8f) continue;
    const float samples[7][2] = {
        {u0, v0},
        {u1, v1},
        {u2, v2},
        {(u0 + u1) * 0.5f, (v0 + v1) * 0.5f},
        {(u1 + u2) * 0.5f, (v1 + v2) * 0.5f},
        {(u2 + u0) * 0.5f, (v2 + v0) * 0.5f},
        {(u0 + u1 + u2) / 3.f, (v0 + v1 + v2) / 3.f},
    };
    int alphaHits = 0;
    bool inside = true;
    for (const auto& sample : samples) {
      int alpha = 255;
      if (!sampleMask(raster, sample[0], sample[1], alpha)) {
        inside = false;
        break;
      }
      if (alpha < 8) alphaHits += 1;
    }
    if (!inside) continue;
    reason[tri] = alphaHits == 7 ? 1 : 3;
  }

  std::vector<uint8_t> keepVert(verts, 0);
  for (uint32_t tri = 0; tri < triangles; tri += 1) {
    if (reason[tri] != 0) continue;
    for (int corner = 0; corner < 3; corner += 1) {
      const uint32_t index = mesh.indices[tri * 3 + corner];
      if (index < verts) keepVert[index] = 1;
    }
  }
  for (uint32_t tri = 0; tri < triangles; tri += 1) {
    if (reason[tri] == 0) continue;
    for (int corner = 0; corner < 3; corner += 1) {
      const uint32_t index = mesh.indices[tri * 3 + corner];
      if (index < verts && keepVert[index]) {
        reason[tri] = 0;
        break;
      }
    }
  }

  int filler = 0;
  for (uint8_t bit : reason) {
    if (bit == 3) filler += 1;
  }
  const bool blockFiller = !force && filler > static_cast<int>(triangles * kFillerCap);
  int removed = 0;
  for (uint8_t bit : reason) {
    if (bit == 1 || (bit == 3 && !blockFiller)) removed += 1;
  }
  const int kept = static_cast<int>(triangles) - removed;
  if (removed <= 0 || kept <= 0) return 0;

  std::vector<uint32_t> next;
  next.reserve(mesh.indices.size());
  for (uint32_t tri = 0; tri < triangles; tri += 1) {
    const bool drop = reason[tri] == 1 || (reason[tri] == 3 && !blockFiller);
    if (drop) continue;
    next.push_back(mesh.indices[tri * 3]);
    next.push_back(mesh.indices[tri * 3 + 1]);
    next.push_back(mesh.indices[tri * 3 + 2]);
  }
  mesh.indices.swap(next);
  return removed;
}
