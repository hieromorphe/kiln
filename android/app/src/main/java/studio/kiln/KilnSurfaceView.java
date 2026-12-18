package studio.kiln;

import android.content.Context;
import android.opengl.GLSurfaceView;
import android.util.AttributeSet;
import android.view.MotionEvent;

import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

public final class KilnSurfaceView extends GLSurfaceView {
    public interface Listener {
        void onPose();
    }

    private float lastX;
    private float lastY;
    private float lastSpan;
    private boolean dragging;
    private Listener listener;

    public void setListener(Listener listener) {
        this.listener = listener;
    }

    public KilnSurfaceView(Context context, AttributeSet attrs) {
        super(context, attrs);
        setEGLContextClientVersion(3);
        setPreserveEGLContextOnPause(true);
        setClickable(true);
        setFocusable(true);
        setFocusableInTouchMode(true);
        setRenderer(new Renderer() {
            @Override
            public void onSurfaceCreated(GL10 gl, EGLConfig config) {
                KilnNative.upload();
            }

            @Override
            public void onSurfaceChanged(GL10 gl, int width, int height) {
                KilnNative.resize(width, height);
            }

            @Override
            public void onDrawFrame(GL10 gl) {
                KilnNative.draw();
            }
        });
        setRenderMode(RENDERMODE_WHEN_DIRTY);
    }

    public void redraw() {
        requestRender();
    }

    public boolean handleTouch(MotionEvent event) {
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
            getParent().requestDisallowInterceptTouchEvent(true);
            setRenderMode(RENDERMODE_CONTINUOUSLY);
        }
        final int count = event.getPointerCount();
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN || event.getActionMasked() == MotionEvent.ACTION_POINTER_DOWN) {
            lastX = midX(event);
            lastY = midY(event);
            lastSpan = count >= 2 ? span(event) : 0;
            dragging = count == 1 && KilnNative.beginDrag(event.getX(), event.getY(), getWidth(), getHeight());
            requestRender();
            return true;
        }
        if (event.getActionMasked() == MotionEvent.ACTION_MOVE) {
            if (count >= 2) {
                dragging = false;
                float next = span(event);
                float x = midX(event);
                float y = midY(event);
                if (lastSpan > 1f) {
                    float factor = next / lastSpan;
                    if (factor > 1.02f || factor < 0.98f) KilnNative.zoom(factor);
                }
                KilnNative.orbit(x - lastX, y - lastY);
                lastSpan = next;
                lastX = x;
                lastY = y;
            } else if (dragging) {
                KilnNative.drag(event.getX(), event.getY());
                lastX = event.getX();
                lastY = event.getY();
            } else {
                KilnNative.orbit(event.getX() - lastX, event.getY() - lastY);
                lastX = event.getX();
                lastY = event.getY();
            }
            requestRender();
            return true;
        }
        dragging = false;
        setRenderMode(RENDERMODE_WHEN_DIRTY);
        if (listener != null && (event.getActionMasked() == MotionEvent.ACTION_UP || event.getActionMasked() == MotionEvent.ACTION_CANCEL)) {
            post(() -> listener.onPose());
        }
        requestRender();
        return true;
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        return handleTouch(event);
    }

    private static float midX(MotionEvent event) {
        if (event.getPointerCount() < 2) return event.getX();
        return (event.getX(0) + event.getX(1)) * 0.5f;
    }

    private static float midY(MotionEvent event) {
        if (event.getPointerCount() < 2) return event.getY();
        return (event.getY(0) + event.getY(1)) * 0.5f;
    }

    private static float span(MotionEvent event) {
        float dx = event.getX(0) - event.getX(1);
        float dy = event.getY(0) - event.getY(1);
        return (float) Math.hypot(dx, dy);
    }
}
