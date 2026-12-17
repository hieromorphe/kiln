package studio.kiln;

import java.nio.ByteBuffer;

public final class KilnNative {
    static {
        System.loadLibrary("kiln");
    }

    private KilnNative() {}

    public static native String version();

    public static native String loadPath(String path);

    public static native int triangles();

    public static native String note();

    public static native String textureName();

    public static native byte[] textureBytes();

    public static native String textureMime();

    public static native int setTexture(ByteBuffer rgba, int width, int height);

    public static native void upload();

    public static native void resize(int width, int height);

    public static native void draw();

    public static native void orbit(float dx, float dy);

    public static native void pan(float dx, float dy);

    public static native void zoom(float factor);

    public static native void frame();

    public static native boolean writeGlb(String path);

    public static native boolean writeGltf(String directory, String stem);

    public static native boolean writeObj(String directory, String stem);

    public static native String writeWeb(String path);

    public static native void clear();

    public static native int count();

    public static native void compose(int style);

    public static native String enhance(int scale, String weights);

    public static native float progress();

    public static native String detail();

    public static native int textureWidth(int index);

    public static native int textureHeight(int index);

    public static native byte[] rgba(int index);

    public static native void setEncoded(int index, byte[] image, String mime);

    public static native int triangleCount();

    public static native int pointCount();

    public static native void setMode(int mode);

    public static native int mode();

    public static native void setBudget(int triangles);

    public static native void setFlags(boolean ground, boolean center, boolean cull, boolean lowMemory);

    public static native String composeNext();

    public static native void addSamples();

    public static native int viewCount();

    public static native int viewIndex(int nth);

    public static native String card(int index);

    public static native void select(int index);

    public static native int selected();

    public static native void setVisible(int index, boolean visible);

    public static native void setLocked(int index, boolean locked);

    public static native void showAll(boolean visible);

    public static native void remove(int index);

    public static native void duplicate(int index);

    public static native void center(int index);

    public static native void ground(int index);

    public static native void reset(int index);

    public static native void fixNormals(int index);

    public static native int trim(int index);

    public static native void scaleTo(int index, float meters);

    public static native void setPose(int index, float x, float y, float z, float yaw, float pitch, float roll, float scale);

    public static native String pose(int index);

    public static native void rename(int index, String name);

    public static native boolean beginDrag(float x, float y, float viewWidth, float viewHeight);

    public static native void drag(float x, float y);

    public static native void setTool(int tool);

    public static native void setGrid(boolean on);

    public static native void setAxes(boolean on);

    public static native boolean grid();

    public static native boolean axes();

    public static native int visibleCount();

    public static native long bytes();

    public static native void grabShot();

    public static native byte[] takeShot();

    public static native int shotWidth();

    public static native int shotHeight();
}
