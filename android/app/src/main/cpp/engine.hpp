#pragma once

#include <cstdint>
#include <string>
#include <vector>

bool engineLoad(const std::string& path, std::string& error, std::string& note, int& triangles, std::string& textureName, std::vector<uint8_t>& texture, std::string& mime);
int engineSetTexture(const uint8_t* rgba, int width, int height);
void engineUpload();
void engineResize(int width, int height);
void engineDraw();
void engineOrbit(float dx, float dy);
void enginePan(float dx, float dy);
void engineZoom(float factor);
void engineFrame();
bool engineWrite(const std::string& path);
bool engineWriteGltf(const std::string& directory, const std::string& stem);
bool engineWriteObj(const std::string& directory, const std::string& stem);
std::string engineWriteWeb(const std::string& path);
void engineClear();
int engineCount();
void engineCompose(int style);
bool engineEnhance(int scale, const std::string& weightsPath, std::string& error);
float engineProgress();
std::string engineDetail();
int engineWidth(int index);
int engineHeight(int index);
std::vector<uint8_t> engineRgba(int index);
void engineSetEncoded(int index, const uint8_t* bytes, size_t size, const std::string& mime);
int engineTriangles();
int enginePoints();
void engineSetMode(int mode);
int engineMode();
void engineSetBudget(int triangles);
void engineSetFlags(bool ground, bool center, bool cull, bool lowMemory);
bool engineComposeNext(std::string& name);
void engineAddSamples();
int engineViewCount();
int engineViewIndex(int nth);
std::string engineCard(int index);
void engineSelect(int index);
int engineSelected();
void engineSetVisible(int index, bool visible);
void engineSetLocked(int index, bool locked);
void engineShowAll(bool visible);
void engineRemove(int index);
void engineDuplicate(int index);
void engineCenter(int index);
void engineGround(int index);
void engineReset(int index);
void engineFixNormals(int index);
int engineTrim(int index);
void engineScaleTo(int index, float meters);
void engineSetPose(int index, float x, float y, float z, float yawDeg, float pitchDeg, float rollDeg, float scale);
std::string enginePose(int index);
void engineRename(int index, const std::string& name);
bool engineBeginDrag(float x, float y, float viewWidth, float viewHeight);
void engineDrag(float x, float y);
void engineSetTool(int tool);
void engineSetGrid(bool on);
void engineSetAxes(bool on);
bool engineGrid();
bool engineAxes();
int engineVisibleCount();
long engineBytes();
void engineGrabShot();
std::vector<uint8_t> engineTakeShot(int& width, int& height);
