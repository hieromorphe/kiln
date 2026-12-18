package studio.kiln;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;

import androidx.documentfile.provider.DocumentFile;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

public final class MainActivity extends Activity {
    private static final int OPEN_TREE = 1;
    private static final int OPEN_FILE = 2;
    private static final int SAVE_GLB = 3;
    private static final int SAVE_PNG = 4;
    private static final int SAVE_GLTF = 5;
    private static final int SAVE_OBJ = 6;
    private static final int SAVE_WEB = 7;
    private static final int[] BUDGETS = {0, 2000000, 1000000, 500000, 0};

    private KilnSurfaceView surface;
    private TextView notice;
    private TextView emptyKicker;
    private TextView emptyTitle;
    private TextView emptyNote;
    private View emptyCard;
    private View compose;
    private View composeNote;
    private View enhanceBlock;
    private View sheet;
    private View footer;
    private View toolbar;
    private View topBar;
    private View modeBar;
    private LinearLayout modelList;
    private EditText nameField;
    private EditText poseX;
    private EditText poseY;
    private EditText poseZ;
    private EditText longest;
    private EditText fileName;
    private TextView footerLeft;
    private TextView footerRight;
    private TextView diagBody;
    private TextView loadLabel;
    private TextView loadNote;
    private TextView placeLabel;
    private TextView exportLabel;
    private Button modeComposer;
    private Button modeExporter;
    private Button clear;
    private Button toolMove;
    private Button toolRotate;
    private Button toolScale;
    private Button grid;
    private Button axes;
    private Button full;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean enhancing = false;
    private boolean filling = false;
    private boolean fullscreen = false;
    private boolean armClear = false;
    private boolean nameDirty = false;
    private int tool = 0;
    private int shotTries = 0;
    private byte[] pendingPng;
    private String stagedName = "kiln-scene";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        surface = findViewById(R.id.surface);
        surface.setListener(this::fillPose);
        findViewById(R.id.touchLayer).setOnTouchListener((v, event) -> surface.handleTouch(event));
        notice = findViewById(R.id.notice);
        emptyCard = findViewById(R.id.emptyCard);
        emptyKicker = findViewById(R.id.emptyKicker);
        emptyTitle = findViewById(R.id.emptyTitle);
        emptyNote = findViewById(R.id.emptyNote);
        compose = findViewById(R.id.compose);
        composeNote = findViewById(R.id.composeNote);
        enhanceBlock = findViewById(R.id.enhanceBlock);
        sheet = findViewById(R.id.sheet);
        footer = findViewById(R.id.footer);
        toolbar = findViewById(R.id.toolbar);
        topBar = findViewById(R.id.topBar);
        modeBar = findViewById(R.id.modeBar);
        modelList = findViewById(R.id.modelList);
        nameField = findViewById(R.id.nameField);
        poseX = findViewById(R.id.poseX);
        poseY = findViewById(R.id.poseY);
        poseZ = findViewById(R.id.poseZ);
        longest = findViewById(R.id.longest);
        fileName = findViewById(R.id.fileName);
        footerLeft = findViewById(R.id.footerLeft);
        footerRight = findViewById(R.id.footerRight);
        diagBody = findViewById(R.id.diagBody);
        loadLabel = findViewById(R.id.loadLabel);
        loadNote = findViewById(R.id.loadNote);
        placeLabel = findViewById(R.id.placeLabel);
        exportLabel = findViewById(R.id.exportLabel);
        modeComposer = findViewById(R.id.modeComposer);
        modeExporter = findViewById(R.id.modeExporter);
        clear = findViewById(R.id.clear);
        toolMove = findViewById(R.id.toolMove);
        toolRotate = findViewById(R.id.toolRotate);
        toolScale = findViewById(R.id.toolScale);
        grid = findViewById(R.id.grid);
        axes = findViewById(R.id.axes);
        full = findViewById(R.id.full);

        Spinner decimate = findViewById(R.id.decimate);
        ArrayAdapter<String> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item,
                new String[]{"Auto · full scan", "2 million triangles", "1 million triangles", "500 thousand triangles", "Off · full detail"});
        decimate.setAdapter(adapter);
        decimate.setOnItemSelectedListener(new android.widget.AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(android.widget.AdapterView<?> parent, View view, int position, long id) {
                KilnNative.setBudget(BUDGETS[Math.max(0, Math.min(position, BUDGETS.length - 1))]);
            }

            @Override
            public void onNothingSelected(android.widget.AdapterView<?> parent) {}
        });

        modeComposer.setOnClickListener(v -> setMode(0));
        modeExporter.setOnClickListener(v -> setMode(1));
        findViewById(R.id.diag).setOnClickListener(v -> {
            View panel = findViewById(R.id.diagPanel);
            panel.setVisibility(panel.getVisibility() == View.VISIBLE ? View.GONE : View.VISIBLE);
            paintToggle((Button) v, panel.getVisibility() == View.VISIBLE);
        });
        findViewById(R.id.openFolder).setOnClickListener(v -> {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(intent, OPEN_TREE);
        });
        findViewById(R.id.addFiles).setOnClickListener(v -> {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"*/*"});
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(intent, OPEN_FILE);
        });
        findViewById(R.id.samples).setOnClickListener(v -> {
            KilnNative.addSamples();
            show("Sample fragments are in the list. Compose scene lines them up.");
            gl(true);
        });
        compose.setOnClickListener(v -> {
            String name = KilnNative.composeNext();
            if (name == null || name.isEmpty()) show("Load at least two unlocked models to compose a scene.");
            else show(name + ". Only those position fields changed. Compose again for the next arrangement.");
            gl(true);
        });
        findViewById(R.id.frame).setOnClickListener(v -> glFrame());
        full.setOnClickListener(v -> {
            fullscreen = !fullscreen;
            topBar.setVisibility(fullscreen ? View.GONE : View.VISIBLE);
            modeBar.setVisibility(fullscreen ? View.GONE : View.VISIBLE);
            sheet.setVisibility(fullscreen ? View.GONE : View.VISIBLE);
            footer.setVisibility(fullscreen ? View.GONE : View.VISIBLE);
            View panel = findViewById(R.id.diagPanel);
            if (fullscreen && panel != null) panel.setVisibility(View.GONE);
            sizeToolbar(fullscreen ? 0.75f : 1f);
            paintToggle(full, fullscreen);
        });
        findViewById(R.id.camera).setOnClickListener(v -> saveScreenshot());
        findViewById(R.id.cameraSave).setOnClickListener(v -> saveScreenshot());
        grid.setOnClickListener(v -> {
            boolean on = !KilnNative.grid();
            KilnNative.setGrid(on);
            paintToggle(grid, on);
            surface.redraw();
        });
        axes.setOnClickListener(v -> {
            boolean on = !KilnNative.axes();
            KilnNative.setAxes(on);
            paintToggle(axes, on);
            surface.redraw();
        });
        toolMove.setOnClickListener(v -> setTool(0));
        toolRotate.setOnClickListener(v -> setTool(1));
        toolScale.setOnClickListener(v -> setTool(2));
        findViewById(R.id.showAll).setOnClickListener(v -> {
            KilnNative.showAll(true);
            refresh();
            surface.redraw();
        });
        findViewById(R.id.hideAll).setOnClickListener(v -> {
            KilnNative.showAll(false);
            refresh();
            surface.redraw();
        });
        clear.setOnClickListener(v -> {
            if (KilnNative.viewCount() == 0) return;
            if (!armClear) {
                armClear = true;
                clear.setText("Confirm clear");
                return;
            }
            armClear = false;
            glClear();
        });
        findViewById(R.id.center).setOnClickListener(v -> transform(KilnNative::center));
        findViewById(R.id.ground).setOnClickListener(v -> transform(KilnNative::ground));
        findViewById(R.id.reset).setOnClickListener(v -> transform(KilnNative::reset));
        findViewById(R.id.duplicate).setOnClickListener(v -> {
            int index = KilnNative.selected();
            if (index < 0) return;
            KilnNative.duplicate(index);
            gl(false);
        });
        findViewById(R.id.normals).setOnClickListener(v -> {
            int index = KilnNative.selected();
            if (index < 0) return;
            KilnNative.fixNormals(index);
            gl(false);
        });
        findViewById(R.id.trim).setOnClickListener(v -> {
            int index = KilnNative.selected();
            if (index < 0) {
                show("Select a model first.");
                return;
            }
            int removed = KilnNative.trim(index);
            if (removed > 0) show("Removed " + removed + " triangles on empty texture padding.");
            else show("No empty texture padding found, or removing it would delete the scan.");
            gl(false);
        });
        findViewById(R.id.applySize).setOnClickListener(v -> {
            int index = KilnNative.selected();
            if (index < 0) return;
            try {
                KilnNative.scaleTo(index, Float.parseFloat(longest.getText().toString()));
                fillPose();
                surface.redraw();
            } catch (NumberFormatException ignored) {
                show("Enter the longest side in the file’s units.");
            }
        });
        findViewById(R.id.enhance2).setOnClickListener(v -> enhance(2, false));
        findViewById(R.id.enhance4).setOnClickListener(v -> enhance(4, false));
        findViewById(R.id.enhanceHigh).setOnClickListener(v -> enhance(2, true));
        findViewById(R.id.export).setOnClickListener(v -> saveAs("model/gltf-binary", fileBase() + ".glb", SAVE_GLB));
        findViewById(R.id.exportGltf).setOnClickListener(v -> saveAs("application/zip", fileBase() + "-gltf.zip", SAVE_GLTF));
        findViewById(R.id.exportObj).setOnClickListener(v -> saveAs("application/zip", fileBase() + "-obj.zip", SAVE_OBJ));
        findViewById(R.id.exportWeb).setOnClickListener(v -> saveAs("model/gltf-binary", fileBase() + "-web.glb", SAVE_WEB));
        nameField.setOnFocusChangeListener((v, has) -> {
            if (!has) commitName();
        });
        nameField.setOnEditorActionListener((v, action, event) -> {
            commitName();
            return false;
        });
        View.OnFocusChangeListener pose = (v, has) -> {
            if (!has) commitPose();
        };
        poseX.setOnFocusChangeListener(pose);
        poseY.setOnFocusChangeListener(pose);
        poseZ.setOnFocusChangeListener(pose);
        fileName.setOnFocusChangeListener((v, has) -> {
            if (has) nameDirty = true;
        });
        wireChecks();
        KilnNative.setMode(0);
        KilnNative.setTool(0);
        KilnNative.setGrid(true);
        KilnNative.setAxes(true);
        paintToggle(grid, true);
        paintToggle(axes, true);
        setTool(0);
        refresh();
    }

    private void wireChecks() {
        CheckBox ground = findViewById(R.id.groundCheck);
        CheckBox center = findViewById(R.id.centerCheck);
        CheckBox back = findViewById(R.id.backCheck);
        CheckBox low = findViewById(R.id.lowCheck);
        ground.setOnCheckedChangeListener((button, checked) -> {
            if (checked) center.setChecked(false);
            pushFlags();
        });
        center.setOnCheckedChangeListener((button, checked) -> {
            if (checked) ground.setChecked(false);
            pushFlags();
        });
        back.setOnCheckedChangeListener((button, checked) -> {
            pushFlags();
            surface.redraw();
        });
        low.setOnCheckedChangeListener((button, checked) -> pushFlags());
    }

    private void pushFlags() {
        CheckBox ground = findViewById(R.id.groundCheck);
        CheckBox center = findViewById(R.id.centerCheck);
        CheckBox back = findViewById(R.id.backCheck);
        CheckBox low = findViewById(R.id.lowCheck);
        KilnNative.setFlags(ground.isChecked(), center.isChecked(), !back.isChecked(), low.isChecked());
    }

    private void setMode(int mode) {
        KilnNative.setMode(mode);
        armClear = false;
        nameDirty = false;
        refresh();
        glFrame();
    }

    private void sizeToolbar(float scale) {
        int px = Math.round(44f * getResources().getDisplayMetrics().density * scale);
        float text = scale < 1f ? 12f : 16f;
        resizeToolbar(toolbar, px, text);
    }

    private void resizeToolbar(View view, int px, float textSp) {
        if (view instanceof Button) {
            ViewGroup.LayoutParams params = view.getLayoutParams();
            params.width = px;
            params.height = px;
            view.setLayoutParams(params);
            ((Button) view).setTextSize(TypedValue.COMPLEX_UNIT_SP, textSp);
            return;
        }
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i += 1) resizeToolbar(group.getChildAt(i), px, textSp);
        }
    }

    private void setTool(int next) {
        tool = next;
        KilnNative.setTool(next);
        paintToggle(toolMove, next == 0);
        paintToggle(toolRotate, next == 1);
        paintToggle(toolScale, next == 2);
    }

    private void paintToggle(Button button, boolean on) {
        button.setBackgroundResource(on ? R.drawable.bg_primary : R.drawable.bg_btn);
        button.setTextColor(on ? 0xFF1A120C : 0xFFEBE7E0);
    }

    private void transform(IntOp op) {
        int index = KilnNative.selected();
        if (index < 0) return;
        op.run(index);
        fillPose();
        surface.redraw();
    }

    private void commitName() {
        if (filling) return;
        int index = KilnNative.selected();
        if (index < 0) return;
        KilnNative.rename(index, nameField.getText().toString());
        if (!nameDirty) fileName.setText(nameField.getText().toString());
        rebuildList();
    }

    private void commitPose() {
        if (filling) return;
        int index = KilnNative.selected();
        if (index < 0) return;
        String raw = KilnNative.pose(index);
        if (raw == null || raw.isEmpty()) return;
        String[] parts = raw.split(" ");
        if (parts.length < 7) return;
        try {
            float x = parse(poseX, Float.parseFloat(parts[0]));
            float y = parse(poseY, Float.parseFloat(parts[1]));
            float z = parse(poseZ, Float.parseFloat(parts[2]));
            KilnNative.setPose(index, x, y, z, Float.parseFloat(parts[3]), Float.parseFloat(parts[4]), Float.parseFloat(parts[5]), Float.parseFloat(parts[6]));
            surface.redraw();
        } catch (NumberFormatException ignored) {
            fillPose();
        }
    }

    private float parse(EditText field, float fallback) {
        try {
            return Float.parseFloat(field.getText().toString());
        } catch (NumberFormatException err) {
            return fallback;
        }
    }

    private void refresh() {
        boolean exporter = KilnNative.mode() == 1;
        paintToggle(modeComposer, !exporter);
        paintToggle(modeExporter, exporter);
        compose.setVisibility(exporter ? View.GONE : View.VISIBLE);
        composeNote.setVisibility(exporter ? View.GONE : View.VISIBLE);
        enhanceBlock.setVisibility(exporter ? View.VISIBLE : View.GONE);
        loadLabel.setText(exporter ? "1 · LOAD" : "MODELS");
        placeLabel.setText(exporter ? "2 · PLACE" : "TRANSFORM");
        exportLabel.setText(exporter ? "3 · EXPORT" : "EXPORT");
        loadNote.setText(exporter
                ? "One model becomes one GLB. OBJ, PLY, GLB, or glTF. A point cloud loads here. The next load replaces it."
                : "Add OBJ, PLY, GLB, and glTF. A point-cloud PLY stays in the scene beside any mesh.");
        emptyKicker.setText(exporter ? "ONE FOLDER" : "EMPTY SCENE");
        emptyTitle.setText(exporter ? "Load a scan to export" : "Drop a scan folder");
        emptyNote.setText(exporter
                ? "OBJ, PLY, GLB, or glTF. Missing textures won’t stop the load."
                : "OBJ, PLY, GLB, and glTF. Add more than one, then compose the scene.");
        int count = KilnNative.viewCount();
        emptyCard.setVisibility(count == 0 ? View.VISIBLE : View.GONE);
        clear.setText(armClear ? "Confirm clear" : "Clear");
        long bytes = KilnNative.bytes();
        footerLeft.setText(count + " models · " + measureText() + " · ~" + formatBytes(bytes));
        footerRight.setText((exporter ? "Single model · " : "Scene · ") + KilnNative.visibleCount() + " visible");
        diagBody.setText("Native app · " + KilnNative.version() + "\n" + footerLeft.getText() + "\n\nMove, Rotate, or Scale, then drag the model. Drag empty space to orbit. Full screen hides the top bars.");
        rebuildList();
        fillPose();
    }

    private void rebuildList() {
        modelList.removeAllViews();
        int selected = KilnNative.selected();
        int count = KilnNative.viewCount();
        for (int nth = 0; nth < count; nth += 1) {
            int index = KilnNative.viewIndex(nth);
            String card = KilnNative.card(index);
            if (card == null) continue;
            String[] parts = card.split("\t", -1);
            String name = parts.length > 0 ? parts[0] : "Model";
            String tris = parts.length > 1 ? parts[1] : "0";
            long pointCount = 0;
            if (parts.length > 4) {
                try {
                    pointCount = Long.parseLong(parts[4]);
                } catch (NumberFormatException ignored) {
                    pointCount = 0;
                }
            }
            long triCount = 0;
            try {
                triCount = Long.parseLong(tris);
            } catch (NumberFormatException ignored) {
                triCount = 0;
            }
            boolean visible = parts.length > 2 && "1".equals(parts[2]);
            boolean locked = parts.length > 3 && "1".equals(parts[3]);
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.VERTICAL);
            row.setBackgroundResource(index == selected ? R.drawable.bg_selected : R.drawable.bg_field);
            row.setPadding(16, 12, 16, 12);
            LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            gap.topMargin = nth == 0 ? 0 : 10;
            row.setLayoutParams(gap);
            TextView title = new TextView(this);
            title.setText(name);
            title.setTextColor(0xFFEBE7E0);
            title.setTextSize(15);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            TextView meta = new TextView(this);
            meta.setText(amountText(triCount, pointCount) + (locked ? " · locked" : "") + (visible ? "" : " · hidden"));
            meta.setTextColor(0xFF6D7582);
            meta.setTextSize(12);
            LinearLayout actions = new LinearLayout(this);
            actions.setOrientation(LinearLayout.HORIZONTAL);
            actions.setGravity(Gravity.CENTER_VERTICAL);
            Button select = small("Select", () -> {
                KilnNative.select(index);
                nameDirty = false;
                refresh();
            });
            Button eye = small(visible ? "Hide" : "Show", () -> {
                KilnNative.setVisible(index, !visible);
                refresh();
                surface.redraw();
            });
            Button lock = small(locked ? "Unlock" : "Lock", () -> {
                KilnNative.setLocked(index, !locked);
                refresh();
            });
            Button remove = small("Delete", () -> glRemove(index));
            actions.addView(select);
            actions.addView(eye);
            actions.addView(lock);
            actions.addView(remove);
            row.addView(title);
            row.addView(meta);
            row.addView(actions);
            row.setOnClickListener(v -> {
                KilnNative.select(index);
                nameDirty = false;
                refresh();
            });
            modelList.addView(row);
        }
    }

    private Button small(String label, Runnable action) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(12);
        button.setTextColor(0xFFEBE7E0);
        button.setBackgroundResource(R.drawable.bg_btn);
        button.setMinHeight(0);
        button.setMinimumHeight(0);
        button.setPadding(18, 8, 18, 8);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.rightMargin = 8;
        params.topMargin = 8;
        button.setLayoutParams(params);
        button.setOnClickListener(v -> action.run());
        return button;
    }

    private void fillPose() {
        if (nameField.hasFocus() || poseX.hasFocus() || poseY.hasFocus() || poseZ.hasFocus()) return;
        int index = KilnNative.selected();
        filling = true;
        if (index < 0) {
            nameField.setText("");
            poseX.setText("");
            poseY.setText("");
            poseZ.setText("");
            longest.setText("");
            filling = false;
            return;
        }
        String card = KilnNative.card(index);
        if (card != null && !nameField.hasFocus()) {
            String name = card.split("\t", -1)[0];
            nameField.setText(name);
            if (!nameDirty) {
                fileName.setText(name);
                stagedName = name;
            }
        }
        String raw = KilnNative.pose(index);
        if (raw != null && !raw.isEmpty()) {
            String[] parts = raw.split(" ");
            if (parts.length >= 8) {
                poseX.setText(trimNum(parts[0]));
                poseY.setText(trimNum(parts[1]));
                poseZ.setText(trimNum(parts[2]));
                longest.setText(trimNum(parts[7]));
            }
        }
        filling = false;
    }

    private static String trimNum(String value) {
        try {
            float number = Float.parseFloat(value);
            if (Math.abs(number) >= 100) return String.format(Locale.US, "%.1f", number);
            return String.format(Locale.US, "%.3f", number);
        } catch (NumberFormatException err) {
            return value;
        }
    }

    private void show(String text) {
        notice.setText(text);
        notice.setVisibility(View.VISIBLE);
        handler.removeCallbacks(hideNotice);
        handler.postDelayed(hideNotice, 4200);
    }

    private final Runnable hideNotice = () -> notice.setVisibility(View.GONE);

    private void gl(boolean frame) {
        surface.queueEvent(() -> {
            KilnNative.upload();
            if (frame) KilnNative.frame();
            surface.redraw();
        });
        refresh();
    }

    private void glFrame() {
        surface.queueEvent(() -> {
            KilnNative.frame();
            surface.redraw();
        });
    }

    private void glClear() {
        surface.queueEvent(() -> {
            KilnNative.clear();
            surface.redraw();
            runOnUiThread(this::refresh);
        });
    }

    private void glRemove(int index) {
        surface.queueEvent(() -> {
            KilnNative.remove(index);
            surface.redraw();
            runOnUiThread(this::refresh);
        });
    }

    private String fileBase() {
        String name = fileName.getText() == null ? "" : fileName.getText().toString().trim();
        if (name.isEmpty()) name = stagedName;
        return name.replaceAll("[\\\\/:*?\"<>|]", "-");
    }

    private boolean lowMemory() {
        CheckBox low = findViewById(R.id.lowCheck);
        return low.isChecked();
    }

    @Override
    protected void onResume() {
        super.onResume();
        surface.onResume();
    }

    @Override
    protected void onPause() {
        surface.onPause();
        super.onPause();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (result != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        if (request == OPEN_TREE) openTree(uri);
        else if (request == OPEN_FILE) loadDocument(DocumentFile.fromSingleUri(this, uri));
        else if (request == SAVE_GLB) saveGlb(uri);
        else if (request == SAVE_PNG) writeBytes(uri, pendingPng, "Saved the screenshot.");
        else if (request == SAVE_GLTF) savePackage(uri, "gltf");
        else if (request == SAVE_OBJ) savePackage(uri, "obj");
        else if (request == SAVE_WEB) saveWeb(uri);
    }

    private void openTree(Uri uri) {
        DocumentFile root = DocumentFile.fromTreeUri(this, uri);
        if (root == null) {
            show("That folder could not be opened.");
            return;
        }
        List<DocumentFile> models = new ArrayList<>();
        collect(root, models, 0);
        if (models.isEmpty()) {
            show("No OBJ, PLY, GLB, or glTF in that folder.");
            return;
        }
        if (models.size() == 1) {
            loadDocument(models.get(0));
            return;
        }
        if (KilnNative.mode() == 1) {
            String[] names = new String[models.size()];
            for (int i = 0; i < models.size(); i += 1) names[i] = models.get(i).getName();
            new AlertDialog.Builder(this)
                    .setTitle("Open a scan")
                    .setItems(names, (dialog, which) -> loadDocument(models.get(which)))
                    .show();
            return;
        }
        show("Loading " + models.size() + " models…");
        new Thread(() -> {
            for (DocumentFile model : models) loadOne(model);
            runOnUiThread(() -> {
                show(KilnNative.viewCount() + " models loaded.");
                gl(true);
            });
        }).start();
    }

    private void collect(DocumentFile dir, List<DocumentFile> out, int depth) {
        if (depth > 6 || out.size() > 400) return;
        DocumentFile[] children = dir.listFiles();
        if (children == null) return;
        for (DocumentFile child : children) {
            if (child.isDirectory()) collect(child, out, depth + 1);
            else if (isModel(child.getName())) out.add(child);
        }
    }

    private static boolean isModel(String name) {
        if (name == null) return false;
        String lower = name.toLowerCase(Locale.US);
        return lower.endsWith(".obj") || lower.endsWith(".ply") || lower.endsWith(".glb") || lower.endsWith(".gltf");
    }

    private void loadDocument(DocumentFile model) {
        if (model == null) return;
        show("Reading " + model.getName() + "…");
        new Thread(() -> {
            String error = loadOne(model);
            runOnUiThread(() -> {
                if (error != null && !error.isEmpty()) show(error);
                else {
                    String note = KilnNative.note();
                    String text = KilnNative.viewCount() + " in this view · " + measureText();
                    if (note != null && !note.isEmpty()) text = text + "\n" + note;
                    show(text);
                }
                gl(true);
            });
        }).start();
    }

    private String loadOne(DocumentFile model) {
        if (model == null || model.getName() == null) return "Could not open that scan.";
        try {
            File staged = stage(model);
            String error = KilnNative.loadPath(staged.getAbsolutePath());
            if (error != null && !error.isEmpty()) return error;
            byte[] embedded = KilnNative.textureBytes();
            String mime = KilnNative.textureMime();
            if (mime == null || mime.isEmpty()) mime = "image/png";
            String textureName = KilnNative.textureName();
            File textureFile = textureName == null || textureName.isEmpty() ? null : new File(staged.getParentFile(), new File(textureName).getName());
            if ((embedded == null || embedded.length == 0) && textureFile != null && textureFile.isFile()) {
                embedded = readAll(textureFile);
                String lower = textureFile.getName().toLowerCase(Locale.US);
                mime = lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : "image/png";
                uploadBitmap(textureFile);
            } else if (embedded != null && embedded.length > 0) {
                uploadBitmap(BitmapFactory.decodeByteArray(embedded, 0, embedded.length));
            }
            int count = KilnNative.count();
            if (embedded != null && embedded.length > 0 && count > 0) KilnNative.setEncoded(count - 1, embedded, mime);
            return "";
        } catch (Exception err) {
            return err.getMessage() == null ? "Could not open that scan." : err.getMessage();
        }
    }

    private File stage(DocumentFile model) throws Exception {
        File dir = new File(getCacheDir(), "scan-" + Integer.toHexString(model.getUri().hashCode()));
        if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("Could not prepare a cache folder.");
        File dest = new File(dir, model.getName());
        if (!dest.isFile() || dest.length() == 0) copy(model, dest);
        DocumentFile parent = model.getParentFile();
        if (parent != null) {
            DocumentFile[] children = parent.listFiles();
            if (children != null) {
                for (DocumentFile child : children) {
                    if (child.isDirectory() || child.getName() == null || child.getUri().equals(model.getUri())) continue;
                    String lower = child.getName().toLowerCase(Locale.US);
                    if (lower.endsWith(".mtl") || lower.endsWith(".bin") || lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".webp")) {
                        File side = new File(dir, child.getName());
                        if (!side.isFile()) copy(child, side);
                    }
                }
            }
        }
        return dest;
    }

    private void copy(DocumentFile source, File dest) throws Exception {
        try (InputStream in = getContentResolver().openInputStream(source.getUri()); OutputStream out = new FileOutputStream(dest)) {
            if (in == null) throw new IllegalStateException("Could not read " + source.getName());
            byte[] buffer = new byte[1024 * 1024];
            int read;
            while ((read = in.read(buffer)) >= 0) out.write(buffer, 0, read);
        }
    }

    private int uploadBitmap(File file) {
        return uploadBitmap(BitmapFactory.decodeFile(file.getAbsolutePath()));
    }

    private int uploadBitmap(Bitmap bitmap) {
        if (bitmap == null) return 0;
        int max = lowMemory() ? 1024 : 8192;
        int width = bitmap.getWidth();
        int height = bitmap.getHeight();
        if (width > max || height > max) {
            float scale = max / (float) Math.max(width, height);
            bitmap = Bitmap.createScaledBitmap(bitmap, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), true);
            width = bitmap.getWidth();
            height = bitmap.getHeight();
        }
        int[] argb = new int[width * height];
        bitmap.getPixels(argb, 0, width, 0, 0, width, height);
        ByteBuffer buffer = ByteBuffer.allocateDirect(width * height * 4).order(ByteOrder.nativeOrder());
        for (int y = height - 1; y >= 0; y -= 1) {
            int row = y * width;
            for (int x = 0; x < width; x += 1) {
                int pixel = argb[row + x];
                buffer.put((byte) ((pixel >> 16) & 255));
                buffer.put((byte) ((pixel >> 8) & 255));
                buffer.put((byte) (pixel & 255));
                buffer.put((byte) ((pixel >> 24) & 255));
            }
        }
        buffer.flip();
        return KilnNative.setTexture(buffer, width, height);
    }

    private void enhance(int scale, boolean high) {
        if (enhancing || KilnNative.viewCount() == 0) {
            show(KilnNative.viewCount() == 0 ? "Load a model before enhancing." : "Enhancement is already running.");
            return;
        }
        enhancing = true;
        show(high ? "Loading the high 2× model…" : "Loading the AI model…");
        new Thread(() -> {
            try {
                String asset = high ? "models/medium-2x/group1-shard1of1.bin" : scale == 4 ? "models/slim-4x/group1-shard1of1.bin" : "models/slim-2x/group1-shard1of1.bin";
                File weights = new File(getFilesDir(), high ? "medium-2x.bin" : scale == 4 ? "slim-4x.bin" : "slim-2x.bin");
                if (!weights.isFile()) {
                    try (InputStream in = getAssets().open(asset); OutputStream out = new FileOutputStream(weights)) {
                        byte[] buffer = new byte[65536];
                        int read;
                        while ((read = in.read(buffer)) >= 0) out.write(buffer, 0, read);
                    }
                }
                handler.post(this::pollEnhance);
                String error = KilnNative.enhance(high ? 2 : scale, weights.getAbsolutePath());
                enhancing = false;
                runOnUiThread(() -> show(error != null && !error.isEmpty() ? error : high ? "Enhanced with the same high 2× model as the web app." : "Enhanced with the same fast model as the web app, at " + scale + "×."));
                surface.queueEvent(() -> {
                    KilnNative.upload();
                    surface.redraw();
                });
            } catch (Exception err) {
                enhancing = false;
                runOnUiThread(() -> show(err.getMessage() == null ? "Could not enhance." : err.getMessage()));
            }
        }).start();
    }

    private void pollEnhance() {
        if (!enhancing) return;
        String text = KilnNative.detail();
        int percent = Math.round(KilnNative.progress() * 100f);
        if (text != null && !text.isEmpty()) show(text + " " + percent + "%");
        handler.postDelayed(this::pollEnhance, 400);
    }

    private void saveScreenshot() {
        if (KilnNative.visibleCount() == 0) {
            show("Show a model before saving a screenshot.");
            return;
        }
        shotTries = 0;
        KilnNative.grabShot();
        surface.redraw();
        handler.postDelayed(this::finishShot, 160);
    }

    private void finishShot() {
        byte[] rgba = KilnNative.takeShot();
        int width = KilnNative.shotWidth();
        int height = KilnNative.shotHeight();
        if (rgba == null || width <= 0 || height <= 0 || rgba.length < width * height * 4) {
            if (shotTries++ < 8) {
                surface.redraw();
                handler.postDelayed(this::finishShot, 120);
            } else show("Could not grab the view.");
            return;
        }
        int[] argb = new int[width * height];
        for (int y = 0; y < height; y += 1) {
            int source = (height - 1 - y) * width * 4;
            for (int x = 0; x < width; x += 1) {
                int pixel = source + x * 4;
                int red = rgba[pixel] & 255;
                int green = rgba[pixel + 1] & 255;
                int blue = rgba[pixel + 2] & 255;
                int alpha = rgba[pixel + 3] & 255;
                argb[y * width + x] = (alpha << 24) | (red << 16) | (green << 8) | blue;
            }
        }
        Bitmap bitmap = Bitmap.createBitmap(argb, width, height, Bitmap.Config.ARGB_8888);
        ByteArrayOutputStream png = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, png);
        bitmap.recycle();
        pendingPng = png.toByteArray();
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("image/png");
        intent.putExtra(Intent.EXTRA_TITLE, fileBase() + ".png");
        startActivityForResult(intent, SAVE_PNG);
    }

    private void encodeTextures() {
        int count = KilnNative.count();
        for (int index = 0; index < count; index += 1) {
            if (KilnNative.mode() != 0 && index != KilnNative.selected() && KilnNative.viewIndex(0) < 0) continue;
            int width = KilnNative.textureWidth(index);
            int height = KilnNative.textureHeight(index);
            byte[] rgba = KilnNative.rgba(index);
            if (rgba == null || width <= 0 || height <= 0 || rgba.length < width * height * 4) continue;
            int[] argb = new int[width * height];
            for (int y = 0; y < height; y += 1) {
                int source = (height - 1 - y) * width * 4;
                for (int x = 0; x < width; x += 1) {
                    int pixel = source + x * 4;
                    int red = rgba[pixel] & 255;
                    int green = rgba[pixel + 1] & 255;
                    int blue = rgba[pixel + 2] & 255;
                    int alpha = rgba[pixel + 3] & 255;
                    argb[y * width + x] = (alpha << 24) | (red << 16) | (green << 8) | blue;
                }
            }
            Bitmap bitmap = Bitmap.createBitmap(argb, width, height, Bitmap.Config.ARGB_8888);
            ByteArrayOutputStream png = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, png);
            bitmap.recycle();
            KilnNative.setEncoded(index, png.toByteArray(), "image/png");
        }
    }

    private void saveAs(String mime, String title, int code) {
        if (KilnNative.visibleCount() == 0) {
            show("Show a model before downloading.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, title);
        startActivityForResult(intent, code);
    }

    private void saveGlb(Uri uri) {
        show("Writing GLB…");
        new Thread(() -> {
            File temp = new File(getCacheDir(), "export.glb");
            encodeTextures();
            boolean ok = KilnNative.writeGlb(temp.getAbsolutePath());
            if (!ok) {
                runOnUiThread(() -> show("Could not write the GLB."));
                return;
            }
            try (InputStream in = new FileInputStream(temp)) {
                byte[] bytes = readStream(in);
                runOnUiThread(() -> writeBytes(uri, bytes, "Saved " + fileBase() + ".glb"));
            } catch (Exception err) {
                runOnUiThread(() -> show(err.getMessage() == null ? "Could not save." : err.getMessage()));
            }
        }).start();
    }

    private void savePackage(Uri uri, String kind) {
        show("obj".equals(kind) ? "Writing OBJ…" : "Writing glTF…");
        new Thread(() -> {
            File dir = new File(getCacheDir(), "export-" + kind);
            if (dir.exists()) {
                File[] old = dir.listFiles();
                if (old != null) for (File file : old) file.delete();
            } else if (!dir.mkdirs()) {
                runOnUiThread(() -> show("Could not prepare the export."));
                return;
            }
            encodeTextures();
            boolean ok = "obj".equals(kind) ? KilnNative.writeObj(dir.getAbsolutePath(), fileBase()) : KilnNative.writeGltf(dir.getAbsolutePath(), fileBase());
            if (!ok) {
                runOnUiThread(() -> show("Could not write that download."));
                return;
            }
            try {
                byte[] zip = zipFlat(dir);
                String done = "obj".equals(kind)
                        ? "Saved the OBJ zip. Unzip it so the OBJ, MTL, and photos stay in the same folder."
                        : "Saved the glTF zip. Unzip it to get the glTF and its buffer.";
                runOnUiThread(() -> writeBytes(uri, zip, done));
            } catch (Exception err) {
                runOnUiThread(() -> show(err.getMessage() == null ? "Could not save." : err.getMessage()));
            }
        }).start();
    }

    private void saveWeb(Uri uri) {
        show("Saving for web…");
        new Thread(() -> {
            File temp = new File(getCacheDir(), "export-web.glb");
            String note = KilnNative.writeWeb(temp.getAbsolutePath());
            if (note == null || note.isEmpty() || !temp.isFile() || temp.length() == 0) {
                runOnUiThread(() -> show("Could not write the web GLB."));
                return;
            }
            try (InputStream in = new FileInputStream(temp)) {
                byte[] bytes = readStream(in);
                runOnUiThread(() -> writeBytes(uri, bytes, note));
            } catch (Exception err) {
                runOnUiThread(() -> show(err.getMessage() == null ? "Could not save." : err.getMessage()));
            }
        }).start();
    }

    private byte[] zipFlat(File dir) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
            File[] files = dir.listFiles();
            if (files == null || files.length == 0) throw new IllegalStateException("The export was empty.");
            byte[] buffer = new byte[65536];
            for (File file : files) {
                if (!file.isFile()) continue;
                zip.putNextEntry(new ZipEntry(file.getName()));
                try (InputStream in = new FileInputStream(file)) {
                    int read;
                    while ((read = in.read(buffer)) >= 0) zip.write(buffer, 0, read);
                }
                zip.closeEntry();
            }
        }
        return bytes.toByteArray();
    }

    private void writeBytes(Uri uri, byte[] bytes, String done) {
        if (bytes == null) {
            show("Nothing to save.");
            return;
        }
        try (OutputStream out = getContentResolver().openOutputStream(uri)) {
            if (out == null) throw new IllegalStateException("Could not save.");
            out.write(bytes);
            show(done);
        } catch (Exception err) {
            show(err.getMessage() == null ? "Could not save." : err.getMessage());
        }
    }

    private static byte[] readAll(File file) throws Exception {
        try (InputStream in = new FileInputStream(file)) {
            return readStream(in);
        }
    }

    private static byte[] readStream(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[65536];
        int read;
        while ((read = in.read(buffer)) >= 0) out.write(buffer, 0, read);
        return out.toByteArray();
    }

    private String measureText() {
        return amountText(KilnNative.triangleCount(), KilnNative.pointCount());
    }

    private static String amountText(long triangles, long points) {
        if (triangles > 0 && points > 0) return formatCount(triangles) + " triangles · " + formatCount(points) + " points";
        if (points > 0) return formatCount(points) + " points";
        return formatCount(triangles) + " triangles";
    }

    private static String formatCount(long value) {
        if (value >= 10_000_000L) return String.format(Locale.US, "%.0fM", value / 1_000_000.0);
        if (value >= 1_000_000L) return String.format(Locale.US, "%.2fM", value / 1_000_000.0);
        if (value >= 100_000L) return String.format(Locale.US, "%.0fk", value / 1_000.0);
        if (value >= 1_000L) return String.format(Locale.US, "%.1fk", value / 1_000.0);
        return Long.toString(value);
    }

    private static String formatBytes(long bytes) {
        if (bytes <= 0) return "0 B";
        final String[] units = {"B", "KB", "MB", "GB"};
        double value = bytes;
        int index = 0;
        while (value >= 1024 && index < units.length - 1) {
            value /= 1024.0;
            index += 1;
        }
        int digits = value >= 10 || index == 0 ? 0 : 1;
        return String.format(Locale.US, digits == 0 ? "%.0f %s" : "%.1f %s", value, units[index]);
    }

    private interface IntOp {
        void run(int index);
    }
}
