#include "engine.hpp"

#include <jni.h>

#include <string>
#include <vector>

#ifndef KILN_VERSION
#define KILN_VERSION "1.0.44"
#endif

static int gTriangles = 0;
static std::string gNote;
static std::string gTextureName;
static std::vector<uint8_t> gTexture;
static std::string gMime;

static std::string fromJava(JNIEnv* env, jstring value) {
  if (!value) return {};
  const char* chars = env->GetStringUTFChars(value, nullptr);
  std::string out = chars ? chars : "";
  if (chars) env->ReleaseStringUTFChars(value, chars);
  return out;
}

extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_version(JNIEnv* env, jclass) {
  return env->NewStringUTF(KILN_VERSION);
}

extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_loadPath(JNIEnv* env, jclass, jstring path) {
  std::string error;
  gNote.clear();
  gTextureName.clear();
  gTexture.clear();
  gMime.clear();
  gTriangles = 0;
  if (!engineLoad(fromJava(env, path), error, gNote, gTriangles, gTextureName, gTexture, gMime)) {
    return env->NewStringUTF(error.c_str());
  }
  return env->NewStringUTF("");
}

extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_triangles(JNIEnv*, jclass) { return gTriangles; }

extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_note(JNIEnv* env, jclass) { return env->NewStringUTF(gNote.c_str()); }

extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_textureName(JNIEnv* env, jclass) {
  return env->NewStringUTF(gTextureName.c_str());
}

extern "C" JNIEXPORT jbyteArray JNICALL Java_studio_kiln_KilnNative_textureBytes(JNIEnv* env, jclass) {
  if (gTexture.empty()) return nullptr;
  jbyteArray array = env->NewByteArray(static_cast<jsize>(gTexture.size()));
  env->SetByteArrayRegion(array, 0, static_cast<jsize>(gTexture.size()), reinterpret_cast<const jbyte*>(gTexture.data()));
  return array;
}

extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_textureMime(JNIEnv* env, jclass) { return env->NewStringUTF(gMime.c_str()); }

extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_setTexture(JNIEnv* env, jclass, jobject buffer, jint width, jint height) {
  auto* rgba = static_cast<const uint8_t*>(env->GetDirectBufferAddress(buffer));
  if (!rgba) return 0;
  const int removed = engineSetTexture(rgba, width, height);
  if (removed > 0) {
    if (!gNote.empty()) gNote += " ";
    gNote += "Removed " + std::to_string(removed) + " triangles on empty texture padding.";
    gTriangles = engineTriangles();
  }
  return removed;
}

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_upload(JNIEnv*, jclass) { engineUpload(); }

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_resize(JNIEnv*, jclass, jint width, jint height) { engineResize(width, height); }

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_draw(JNIEnv*, jclass) { engineDraw(); }

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_orbit(JNIEnv*, jclass, jfloat dx, jfloat dy) { engineOrbit(dx, dy); }

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_pan(JNIEnv*, jclass, jfloat dx, jfloat dy) { enginePan(dx, dy); }

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_zoom(JNIEnv*, jclass, jfloat factor) { engineZoom(factor); }

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_frame(JNIEnv*, jclass) { engineFrame(); }

extern "C" JNIEXPORT jboolean JNICALL Java_studio_kiln_KilnNative_writeGlb(JNIEnv* env, jclass, jstring path) {
  return engineWrite(fromJava(env, path)) ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jboolean JNICALL Java_studio_kiln_KilnNative_writeGltf(JNIEnv* env, jclass, jstring directory, jstring stem) {
  return engineWriteGltf(fromJava(env, directory), fromJava(env, stem)) ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jboolean JNICALL Java_studio_kiln_KilnNative_writeObj(JNIEnv* env, jclass, jstring directory, jstring stem) {
  return engineWriteObj(fromJava(env, directory), fromJava(env, stem)) ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_writeWeb(JNIEnv* env, jclass, jstring path) {
  return env->NewStringUTF(engineWriteWeb(fromJava(env, path)).c_str());
}

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_clear(JNIEnv*, jclass) { engineClear(); }

extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_count(JNIEnv*, jclass) { return engineCount(); }

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_compose(JNIEnv*, jclass, jint which) { engineCompose(which); }

extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_enhance(JNIEnv* env, jclass, jint scale, jstring weights) {
  std::string error;
  if (!engineEnhance(scale, fromJava(env, weights), error)) return env->NewStringUTF(error.c_str());
  return env->NewStringUTF("");
}

extern "C" JNIEXPORT jfloat JNICALL Java_studio_kiln_KilnNative_progress(JNIEnv*, jclass) { return engineProgress(); }

extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_detail(JNIEnv* env, jclass) { return env->NewStringUTF(engineDetail().c_str()); }

extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_textureWidth(JNIEnv*, jclass, jint index) { return engineWidth(index); }

extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_textureHeight(JNIEnv*, jclass, jint index) { return engineHeight(index); }

extern "C" JNIEXPORT jbyteArray JNICALL Java_studio_kiln_KilnNative_rgba(JNIEnv* env, jclass, jint index) {
  const std::vector<uint8_t> bytes = engineRgba(index);
  if (bytes.empty()) return nullptr;
  jbyteArray array = env->NewByteArray(static_cast<jsize>(bytes.size()));
  env->SetByteArrayRegion(array, 0, static_cast<jsize>(bytes.size()), reinterpret_cast<const jbyte*>(bytes.data()));
  return array;
}

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setEncoded(JNIEnv* env, jclass, jint index, jbyteArray image, jstring mime) {
  if (!image) return;
  const jsize n = env->GetArrayLength(image);
  std::vector<uint8_t> bytes(static_cast<size_t>(n));
  env->GetByteArrayRegion(image, 0, n, reinterpret_cast<jbyte*>(bytes.data()));
  engineSetEncoded(index, bytes.data(), bytes.size(), fromJava(env, mime));
}

extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_triangleCount(JNIEnv*, jclass) { return engineTriangles(); }

extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_pointCount(JNIEnv*, jclass) { return enginePoints(); }

static int gShotW = 0;
static int gShotH = 0;

extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setMode(JNIEnv*, jclass, jint mode) { engineSetMode(mode); }
extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_mode(JNIEnv*, jclass) { return engineMode(); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setBudget(JNIEnv*, jclass, jint triangles) { engineSetBudget(triangles); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setFlags(JNIEnv*, jclass, jboolean ground, jboolean center, jboolean cull, jboolean low) {
  engineSetFlags(ground == JNI_TRUE, center == JNI_TRUE, cull == JNI_TRUE, low == JNI_TRUE);
}
extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_composeNext(JNIEnv* env, jclass) {
  std::string name;
  if (!engineComposeNext(name)) return env->NewStringUTF("");
  return env->NewStringUTF(name.c_str());
}
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_addSamples(JNIEnv*, jclass) { engineAddSamples(); }
extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_viewCount(JNIEnv*, jclass) { return engineViewCount(); }
extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_viewIndex(JNIEnv*, jclass, jint nth) { return engineViewIndex(nth); }
extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_card(JNIEnv* env, jclass, jint index) { return env->NewStringUTF(engineCard(index).c_str()); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_select(JNIEnv*, jclass, jint index) { engineSelect(index); }
extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_selected(JNIEnv*, jclass) { return engineSelected(); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setVisible(JNIEnv*, jclass, jint index, jboolean visible) { engineSetVisible(index, visible == JNI_TRUE); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setLocked(JNIEnv*, jclass, jint index, jboolean locked) { engineSetLocked(index, locked == JNI_TRUE); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_showAll(JNIEnv*, jclass, jboolean visible) { engineShowAll(visible == JNI_TRUE); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_remove(JNIEnv*, jclass, jint index) { engineRemove(index); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_duplicate(JNIEnv*, jclass, jint index) { engineDuplicate(index); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_center(JNIEnv*, jclass, jint index) { engineCenter(index); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_ground(JNIEnv*, jclass, jint index) { engineGround(index); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_reset(JNIEnv*, jclass, jint index) { engineReset(index); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_fixNormals(JNIEnv*, jclass, jint index) { engineFixNormals(index); }
extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_trim(JNIEnv*, jclass, jint index) { return engineTrim(index); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_scaleTo(JNIEnv*, jclass, jint index, jfloat meters) { engineScaleTo(index, meters); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setPose(JNIEnv*, jclass, jint index, jfloat x, jfloat y, jfloat z, jfloat yaw, jfloat pitch, jfloat roll, jfloat scale) {
  engineSetPose(index, x, y, z, yaw, pitch, roll, scale);
}
extern "C" JNIEXPORT jstring JNICALL Java_studio_kiln_KilnNative_pose(JNIEnv* env, jclass, jint index) { return env->NewStringUTF(enginePose(index).c_str()); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_rename(JNIEnv* env, jclass, jint index, jstring name) { engineRename(index, fromJava(env, name)); }
extern "C" JNIEXPORT jboolean JNICALL Java_studio_kiln_KilnNative_beginDrag(JNIEnv*, jclass, jfloat x, jfloat y, jfloat viewWidth, jfloat viewHeight) {
  return engineBeginDrag(x, y, viewWidth, viewHeight) ? JNI_TRUE : JNI_FALSE;
}
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_drag(JNIEnv*, jclass, jfloat x, jfloat y) { engineDrag(x, y); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setTool(JNIEnv*, jclass, jint tool) { engineSetTool(tool); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setGrid(JNIEnv*, jclass, jboolean on) { engineSetGrid(on == JNI_TRUE); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_setAxes(JNIEnv*, jclass, jboolean on) { engineSetAxes(on == JNI_TRUE); }
extern "C" JNIEXPORT jboolean JNICALL Java_studio_kiln_KilnNative_grid(JNIEnv*, jclass) { return engineGrid() ? JNI_TRUE : JNI_FALSE; }
extern "C" JNIEXPORT jboolean JNICALL Java_studio_kiln_KilnNative_axes(JNIEnv*, jclass) { return engineAxes() ? JNI_TRUE : JNI_FALSE; }
extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_visibleCount(JNIEnv*, jclass) { return engineVisibleCount(); }
extern "C" JNIEXPORT jlong JNICALL Java_studio_kiln_KilnNative_bytes(JNIEnv*, jclass) { return static_cast<jlong>(engineBytes()); }
extern "C" JNIEXPORT void JNICALL Java_studio_kiln_KilnNative_grabShot(JNIEnv*, jclass) { engineGrabShot(); }
extern "C" JNIEXPORT jbyteArray JNICALL Java_studio_kiln_KilnNative_takeShot(JNIEnv* env, jclass) {
  const std::vector<uint8_t> bytes = engineTakeShot(gShotW, gShotH);
  if (bytes.empty()) return nullptr;
  jbyteArray array = env->NewByteArray(static_cast<jsize>(bytes.size()));
  env->SetByteArrayRegion(array, 0, static_cast<jsize>(bytes.size()), reinterpret_cast<const jbyte*>(bytes.data()));
  return array;
}
extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_shotWidth(JNIEnv*, jclass) { return gShotW; }
extern "C" JNIEXPORT jint JNICALL Java_studio_kiln_KilnNative_shotHeight(JNIEnv*, jclass) { return gShotH; }
