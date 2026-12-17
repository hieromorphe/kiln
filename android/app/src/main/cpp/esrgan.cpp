#include "esrgan.hpp"

#include <algorithm>
#include <cmath>
#include <fstream>
#include <thread>

namespace {

struct Tensor {
  int h = 0;
  int w = 0;
  int c = 0;
  std::vector<float> v;
  float& at(int y, int x, int channel) { return v[(static_cast<size_t>(y) * w + x) * c + channel]; }
  float get(int y, int x, int channel) const { return v[(static_cast<size_t>(y) * w + x) * c + channel]; }
};

struct Kernel {
  const float* weight = nullptr;
  const float* bias = nullptr;
  int kH = 1;
  int kW = 1;
  int inC = 0;
  int outC = 0;
};

struct Net {
  std::vector<float> raw;
  Kernel f0, f11, f21, fm1, gff1, gff2, lff1, lff2, sr, upn1, upn2, upn3;
  Kernel blocks[10];
  Kernel lffs[10];
  bool high = false;
  int scale = 2;
};

int floatsOf(int a, int b = 1, int c = 1, int d = 1) { return a * b * c * d; }

const float* take(const float*& cursor, const float* end, int count) {
  if (cursor + count > end) return nullptr;
  const float* out = cursor;
  cursor += count;
  return out;
}

bool loadNet(const std::string& path, int scale, Net& net, std::string& error) {
  std::ifstream file(path, std::ios::binary);
  if (!file) {
    error = "The upscaler weights are not in the app.";
    return false;
  }
  file.seekg(0, std::ios::end);
  const auto bytes = static_cast<size_t>(file.tellg());
  file.seekg(0);
  if (bytes % 4 != 0) {
    error = "The upscaler weights are damaged.";
    return false;
  }
  net.raw.resize(bytes / 4);
  file.read(reinterpret_cast<char*>(net.raw.data()), static_cast<std::streamsize>(bytes));
  const float* cursor = net.raw.data();
  const float* end = cursor + net.raw.size();
  auto kernel = [&](Kernel& slot, int kH, int kW, int inC, int outC) {
    slot.kH = kH;
    slot.kW = kW;
    slot.inC = inC;
    slot.outC = outC;
    slot.weight = take(cursor, end, floatsOf(kH, kW, inC, outC));
    slot.bias = take(cursor, end, outC);
    return slot.weight && slot.bias;
  };
  if (bytes == 2772940) {
    Kernel convs[11];
    Kernel locals[10];
    bool ok = true;
    for (int i = 0; i < 11; i += 1) ok = ok && kernel(convs[i], 3, 3, 64, 64);
    ok = ok && kernel(net.fm1, 3, 3, 3, 64) && kernel(net.gff1, 1, 1, 640, 64) && kernel(net.gff2, 3, 3, 64, 64);
    for (int i = 0; i < 10; i += 1) ok = ok && kernel(locals[i], 1, 1, 128, 64);
    ok = ok && kernel(net.sr, 3, 3, 12, 3) && kernel(net.upn1, 5, 5, 64, 64) && kernel(net.upn2, 3, 3, 64, 32) && kernel(net.upn3, 3, 3, 32, 12);
    if (!ok || cursor != end) {
      error = "The upscaler weights do not match this app.";
      return false;
    }
    net.f0 = convs[0];
    for (int i = 0; i < 9; i += 1) net.blocks[i] = convs[i + 2];
    net.blocks[9] = convs[1];
    net.lffs[0] = locals[0];
    for (int i = 1; i < 9; i += 1) net.lffs[i] = locals[i + 1];
    net.lffs[9] = locals[1];
    net.high = true;
    net.scale = 2;
    return true;
  }
  const int upChannels = scale == 4 ? 48 : 12;
  const bool ok = kernel(net.f0, 3, 3, 64, 64) && kernel(net.f11, 3, 3, 64, 4) && kernel(net.f21, 3, 3, 64, 4) && kernel(net.fm1, 3, 3, 3, 64) &&
                  kernel(net.gff1, 1, 1, 128, 64) && kernel(net.gff2, 3, 3, 64, 64) && kernel(net.lff1, 1, 1, 68, 64) && kernel(net.lff2, 1, 1, 68, 64) &&
                  kernel(net.sr, 3, 3, upChannels, 3) && kernel(net.upn1, 5, 5, 64, 64) && kernel(net.upn2, 3, 3, 64, 32) &&
                  kernel(net.upn3, 3, 3, 32, upChannels);
  if (!ok || cursor != end) {
    error = "The upscaler weights do not match this app.";
    return false;
  }
  net.scale = scale;
  return true;
}

Tensor makeTensor(int h, int w, int c) {
  Tensor tensor;
  tensor.h = h;
  tensor.w = w;
  tensor.c = c;
  tensor.v.assign(static_cast<size_t>(h) * w * c, 0.f);
  return tensor;
}

void conv(const Tensor& in, const Kernel& kernel, bool relu, Tensor& out) {
  out = makeTensor(in.h, in.w, kernel.outC);
  const int padY = kernel.kH / 2;
  const int padX = kernel.kW / 2;
  const int threads = std::max(1, std::min(in.h, static_cast<int>(std::thread::hardware_concurrency())));
  auto rows = [&](int y0, int y1) {
    for (int y = y0; y < y1; y += 1) {
      for (int x = 0; x < in.w; x += 1) {
        float* pixel = &out.at(y, x, 0);
        for (int oc = 0; oc < kernel.outC; oc += 1) pixel[oc] = kernel.bias[oc];
        for (int ky = 0; ky < kernel.kH; ky += 1) {
          const int iy = y + ky - padY;
          if (iy < 0 || iy >= in.h) continue;
          for (int kx = 0; kx < kernel.kW; kx += 1) {
            const int ix = x + kx - padX;
            if (ix < 0 || ix >= in.w) continue;
            const float* src = &in.v[(static_cast<size_t>(iy) * in.w + ix) * in.c];
            for (int ic = 0; ic < kernel.inC; ic += 1) {
              const float sample = src[ic];
              const float* filter = kernel.weight + (((ky * kernel.kW + kx) * kernel.inC + ic) * kernel.outC);
              for (int oc = 0; oc < kernel.outC; oc += 1) pixel[oc] += sample * filter[oc];
            }
          }
        }
        if (relu) {
          for (int oc = 0; oc < kernel.outC; oc += 1) pixel[oc] = std::max(0.f, pixel[oc]);
        }
      }
    }
  };
  if (threads == 1) {
    rows(0, in.h);
    return;
  }
  std::vector<std::thread> pool;
  const int span = (in.h + threads - 1) / threads;
  for (int t = 0; t < threads; t += 1) {
    const int y0 = t * span;
    const int y1 = std::min(in.h, y0 + span);
    if (y0 >= y1) break;
    pool.emplace_back(rows, y0, y1);
  }
  for (auto& worker : pool) worker.join();
}

Tensor concat(const Tensor& a, const Tensor& b) {
  Tensor out = makeTensor(a.h, a.w, a.c + b.c);
  for (int y = 0; y < a.h; y += 1) {
    for (int x = 0; x < a.w; x += 1) {
      float* dst = &out.at(y, x, 0);
      const float* as = &a.v[(static_cast<size_t>(y) * a.w + x) * a.c];
      const float* bs = &b.v[(static_cast<size_t>(y) * b.w + x) * b.c];
      for (int c = 0; c < a.c; c += 1) dst[c] = as[c];
      for (int c = 0; c < b.c; c += 1) dst[a.c + c] = bs[c];
    }
  }
  return out;
}

Tensor add(const Tensor& a, const Tensor& b) {
  Tensor out = a;
  for (size_t i = 0; i < out.v.size(); i += 1) out.v[i] += b.v[i];
  return out;
}

Tensor upsample(const Tensor& in, int scale) {
  Tensor out = makeTensor(in.h * scale, in.w * scale, in.c);
  for (int y = 0; y < out.h; y += 1) {
    for (int x = 0; x < out.w; x += 1) {
      const float* src = &in.v[(static_cast<size_t>(y / scale) * in.w + x / scale) * in.c];
      float* dst = &out.at(y, x, 0);
      for (int c = 0; c < in.c; c += 1) dst[c] = src[c];
    }
  }
  return out;
}

Tensor concatAll(const std::vector<Tensor>& parts) {
  int channels = 0;
  for (const Tensor& part : parts) channels += part.c;
  Tensor out = makeTensor(parts[0].h, parts[0].w, channels);
  for (int y = 0; y < out.h; y += 1) {
    for (int x = 0; x < out.w; x += 1) {
      float* dst = &out.at(y, x, 0);
      int cursor = 0;
      for (const Tensor& part : parts) {
        const float* src = &part.v[(static_cast<size_t>(y) * part.w + x) * part.c];
        for (int c = 0; c < part.c; c += 1) dst[cursor + c] = src[c];
        cursor += part.c;
      }
    }
  }
  return out;
}

Tensor forwardHigh(const Tensor& image, const Net& net) {
  Tensor fm1, f0;
  conv(image, net.fm1, false, fm1);
  conv(fm1, net.f0, false, f0);
  std::vector<Tensor> dense;
  dense.reserve(10);
  Tensor prev = f0;
  for (int i = 0; i < 10; i += 1) {
    Tensor grown, joined, fused, next;
    conv(prev, net.blocks[i], true, grown);
    joined = concat(prev, grown);
    conv(joined, net.lffs[i], false, fused);
    next = add(fused, prev);
    dense.push_back(std::move(next));
    prev = dense.back();
  }
  Tensor cats = concatAll(dense);
  Tensor gff1, gff2, fdf, upn1, upn2, upn3, up, sr;
  conv(cats, net.gff1, false, gff1);
  conv(gff1, net.gff2, false, gff2);
  fdf = add(gff2, fm1);
  conv(fdf, net.upn1, true, upn1);
  conv(upn1, net.upn2, true, upn2);
  conv(upn2, net.upn3, false, upn3);
  up = upsample(upn3, net.scale);
  conv(up, net.sr, false, sr);
  return sr;
}

Tensor forward(const Tensor& image, const Net& net) {
  if (net.high) return forwardHigh(image, net);
  Tensor fm1, f0, f11, cat1, lff1, lrl1, f21, cat2, lff2, lrl2, cats, gff1, gff2, fdf, upn1, upn2, upn3, up, sr;
  conv(image, net.fm1, false, fm1);
  conv(fm1, net.f0, false, f0);
  conv(f0, net.f11, true, f11);
  cat1 = concat(f0, f11);
  conv(cat1, net.lff1, false, lff1);
  lrl1 = add(lff1, f0);
  conv(lrl1, net.f21, true, f21);
  cat2 = concat(lrl1, f21);
  conv(cat2, net.lff2, false, lff2);
  lrl2 = add(lff2, lrl1);
  cats = concat(lrl1, lrl2);
  conv(cats, net.gff1, false, gff1);
  conv(gff1, net.gff2, false, gff2);
  fdf = add(gff2, fm1);
  conv(fdf, net.upn1, true, upn1);
  conv(upn1, net.upn2, true, upn2);
  conv(upn2, net.upn3, false, upn3);
  up = upsample(upn3, net.scale);
  conv(up, net.sr, false, sr);
  return sr;
}

Tensor fit(const Tensor& in, int limit) {
  const int edge = std::max(in.w, in.h);
  if (edge <= limit) return in;
  const float scale = static_cast<float>(limit) / static_cast<float>(edge);
  const int w = std::max(1, static_cast<int>(std::lround(in.w * scale)));
  const int h = std::max(1, static_cast<int>(std::lround(in.h * scale)));
  Tensor out = makeTensor(h, w, in.c);
  for (int y = 0; y < h; y += 1) {
    const float fy = (static_cast<float>(y) + 0.5f) * in.h / h - 0.5f;
    const int y0 = std::clamp(static_cast<int>(std::floor(fy)), 0, in.h - 1);
    const int y1 = std::min(in.h - 1, y0 + 1);
    const float ty = std::clamp(fy - y0, 0.f, 1.f);
    for (int x = 0; x < w; x += 1) {
      const float fx = (static_cast<float>(x) + 0.5f) * in.w / w - 0.5f;
      const int x0 = std::clamp(static_cast<int>(std::floor(fx)), 0, in.w - 1);
      const int x1 = std::min(in.w - 1, x0 + 1);
      const float tx = std::clamp(fx - x0, 0.f, 1.f);
      for (int c = 0; c < in.c; c += 1) {
        const float v00 = in.get(y0, x0, c);
        const float v10 = in.get(y0, x1, c);
        const float v01 = in.get(y1, x0, c);
        const float v11 = in.get(y1, x1, c);
        out.at(y, x, c) = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
      }
    }
  }
  return out;
}

Tensor cropRun(const Tensor& image, const Net& net, int x0, int y0, int x1, int y1) {
  Tensor patch = makeTensor(y1 - y0, x1 - x0, image.c);
  for (int y = 0; y < patch.h; y += 1) {
    for (int x = 0; x < patch.w; x += 1) {
      for (int c = 0; c < image.c; c += 1) patch.at(y, x, c) = image.get(y0 + y, x0 + x, c);
    }
  }
  return forward(patch, net);
}

}  // namespace

bool enhanceRgb(
    const uint8_t* rgba,
    int width,
    int height,
    int scale,
    const std::string& weightsPath,
    std::vector<uint8_t>& outRgba,
    int& outWidth,
    int& outHeight,
    std::string& error,
    std::function<void(float, const char*)> progress) {
  if (!rgba || width < 2 || height < 2 || (scale != 2 && scale != 4)) {
    error = "This texture is too small to enhance.";
    return false;
  }
  Net net;
  if (!loadNet(weightsPath, scale, net, error)) return false;
  Tensor image = makeTensor(height, width, 3);
  for (int y = 0; y < height; y += 1) {
    for (int x = 0; x < width; x += 1) {
      const uint8_t* p = rgba + (static_cast<size_t>(y) * width + x) * 4;
      image.at(y, x, 0) = p[0] / 255.f;
      image.at(y, x, 1) = p[1] / 255.f;
      image.at(y, x, 2) = p[2] / 255.f;
    }
  }
  const int limit = net.high ? 256 : (scale == 4 ? 384 : 512);
  image = fit(image, limit);
  const int patch = 32;
  const int pad = 4;
  Tensor output = makeTensor(image.h * scale, image.w * scale, 3);
  const int tilesX = (image.w + patch - 1) / patch;
  const int tilesY = (image.h + patch - 1) / patch;
  const int tiles = std::max(1, tilesX * tilesY);
  int done = 0;
  for (int y = 0; y < image.h; y += patch) {
    for (int x = 0; x < image.w; x += patch) {
      const int x0 = std::max(0, x - pad);
      const int y0 = std::max(0, y - pad);
      const int x1 = std::min(image.w, std::min(image.w, x + patch + pad));
      const int y1 = std::min(image.h, y + patch + pad);
      Tensor sr = cropRun(image, net, x0, y0, x1, y1);
      const int ox = (x - x0) * scale;
      const int oy = (y - y0) * scale;
      const int copyW = std::min(patch, image.w - x) * scale;
      const int copyH = std::min(patch, image.h - y) * scale;
      for (int py = 0; py < copyH; py += 1) {
        for (int px = 0; px < copyW; px += 1) {
          for (int c = 0; c < 3; c += 1) output.at(y * scale + py, x * scale + px, c) = sr.get(oy + py, ox + px, c);
        }
      }
      done += 1;
      if (progress) progress(static_cast<float>(done) / tiles, "Enhancing texture…");
    }
  }
  outWidth = output.w;
  outHeight = output.h;
  outRgba.assign(static_cast<size_t>(outWidth) * outHeight * 4, 255);
  float peak = 0;
  for (float value : output.v) peak = std::max(peak, value);
  const float gain = peak > 0.f && peak <= 1.5f ? 255.f : 1.f;
  for (int y = 0; y < outHeight; y += 1) {
    for (int x = 0; x < outWidth; x += 1) {
      uint8_t* p = outRgba.data() + (static_cast<size_t>(y) * outWidth + x) * 4;
      for (int c = 0; c < 3; c += 1) {
        const int byte = static_cast<int>(std::lround(output.get(y, x, c) * gain));
        p[c] = static_cast<uint8_t>(std::clamp(byte, 0, 255));
      }
      const int sx = std::min(width - 1, x * width / outWidth);
      const int sy = std::min(height - 1, y * height / outHeight);
      p[3] = rgba[(static_cast<size_t>(sy) * width + sx) * 4 + 3];
    }
  }
  return true;
}
