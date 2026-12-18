cmake_minimum_required(VERSION 3.22.1)
project(kiln)

set(KILN_VERSION_FILE "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../VERSION")
if (EXISTS "${KILN_VERSION_FILE}")
  file(READ "${KILN_VERSION_FILE}" KILN_VERSION)
  string(STRIP "${KILN_VERSION}" KILN_VERSION)
else()
  set(KILN_VERSION "1.0.44")
endif()

add_library(kiln SHARED
  jni.cpp render.cpp mesh.cpp obj.cpp ply.cpp gltf.cpp esrgan.cpp trim.cpp sample.cpp export.cpp
  third_party/meshoptimizer/allocator.cpp
  third_party/meshoptimizer/indexcodec.cpp
  third_party/meshoptimizer/vertexcodec.cpp)
target_compile_features(kiln PRIVATE cxx_std_17)
target_include_directories(kiln PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/third_party/meshoptimizer)
target_compile_definitions(kiln PRIVATE KILN_VERSION="${KILN_VERSION}" MESHOPTIMIZER_NO_SIMD)
set_source_files_properties(
  third_party/meshoptimizer/allocator.cpp
  third_party/meshoptimizer/indexcodec.cpp
  third_party/meshoptimizer/vertexcodec.cpp
  PROPERTIES COMPILE_DEFINITIONS "MESHOPTIMIZER_NO_SIMD;NDEBUG")
target_link_libraries(kiln GLESv3 log android z)
