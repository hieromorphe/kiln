#include "mesh.hpp"

#include <fstream>
#include <iostream>

static int fail(const char* message, const Mesh& mesh) {
  std::cerr << message << " " << mesh.error << "\n";
  return 1;
}

int main() {
  {
    std::ofstream file("/tmp/kiln-test.obj");
    file << "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\nf 1 3 4\n";
  }
  Mesh obj;
  if (!loadModelFile("/tmp/kiln-test.obj", obj) || meshTriangles(obj) != 2) return fail("obj", obj);
  if (!writeGlbFile(obj, "/tmp/kiln-test.glb", nullptr, "")) return fail("write", obj);
  Mesh glb;
  if (!loadModelFile("/tmp/kiln-test.glb", glb) || meshTriangles(glb) != 2) return fail("glb", glb);
  {
    std::ofstream file("/tmp/kiln-test.ply");
    file << "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n"
            "property uchar red\nproperty uchar green\nproperty uchar blue\nelement face 1\n"
            "property list uchar int vertex_indices\nend_header\n0 0 0 255 0 0\n1 0 0 0 255 0\n0 1 0 0 0 255\n3 0 1 2\n";
  }
  Mesh ply;
  if (!loadModelFile("/tmp/kiln-test.ply", ply) || meshTriangles(ply) != 1 || !ply.hasColor) return fail("ply", ply);
  std::cout << "ok\n";
  return 0;
}
