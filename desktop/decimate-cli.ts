import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { decimatedWebGlb, formatDiskResult } from "../src/composer/disk-decimate.ts";
import { enableDiskDecimate } from "../src/composer/format.ts";

const input = process.argv[2];
const output = process.argv[3];
const target = Number(process.argv[4] || 1_000_000);

function report(payload: unknown) {
  process.stdout.write(`KILN ${JSON.stringify(payload)}\n`);
}

if (!input || !output || !Number.isFinite(target) || target < 1000) {
  process.stderr.write("Usage: kiln-decimate input.glb output.glb [triangles]\n");
  process.exit(2);
}

enableDiskDecimate();

async function main() {
  const source = await readFile(input);
  const file = new File([source], basename(input));
  const result = await decimatedWebGlb(file, (progress) => report(progress), target);
  await writeFile(output, result.bytes);
  report({
    done: true,
    triangles: result.triangles,
    bytes: result.bytes.byteLength,
    note: formatDiskResult(basename(input), result.triangles, result.bytes.byteLength),
    notes: result.notes,
  });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "The archive could not be thinned.";
  report({ done: false, error: message });
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
