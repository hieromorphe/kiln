export interface KilnUpscaleModel {
  scale?: number;
  path?: string;
  modelType?: string;
  setup?: (tf: unknown) => void;
  inputRange?: number[];
  outputRange?: number[];
  _internals?: { path?: string; name?: string; version?: string };
}

export interface KilnTensor {
  shape: number[];
  data: () => Promise<Float32Array | Int32Array | Uint8Array>;
  dispose: () => void;
}

declare module "@upscalerjs/esrgan-slim/2x" {
  const model: import("./upscale-models").KilnUpscaleModel;
  export default model;
}
declare module "@upscalerjs/esrgan-slim/4x" {
  const model: import("./upscale-models").KilnUpscaleModel;
  export default model;
}
declare module "@upscalerjs/esrgan-medium/2x" {
  const model: import("./upscale-models").KilnUpscaleModel;
  export default model;
}
declare module "@upscalerjs/esrgan-medium/4x" {
  const model: import("./upscale-models").KilnUpscaleModel;
  export default model;
}

declare module "upscaler" {
  import type { KilnTensor, KilnUpscaleModel } from "./upscale-models";
  export default class Upscaler {
    constructor(opts?: { model?: KilnUpscaleModel });
    ready: Promise<void>;
    upscale(
      image: CanvasImageSource | ImageBitmap,
      options?: {
        output?: "tensor" | "base64";
        patchSize?: number;
        padding?: number;
        awaitNextFrame?: boolean;
        signal?: AbortSignal;
        progress?: (amount: number, slice?: { dispose?: () => void }) => void;
      },
    ): Promise<KilnTensor>;
    abort(): void;
    getModel(): Promise<{ model: { save: (url: string) => Promise<unknown> } }>;
  }
}
