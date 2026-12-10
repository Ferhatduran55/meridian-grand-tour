import type {
  BakedChunk,
  BuildInput,
  DemGrid,
  LandFeature,
  VectorTileInput,
  WorkerRequest,
  WorkerResponse,
} from "./types";

export class WorkerClient {
  private worker = new Worker(
    new URL("./WorldBuilderWorker.ts", import.meta.url),
    { type: "module" },
  );
  private sequence = 0;
  private disposed = false;
  private tasks = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (reason: Error) => void }
  >();

  constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      const task = this.tasks.get(data.id);
      if (!task) return;
      this.tasks.delete(data.id);
      if (data.error) task.reject(new Error(data.error));
      else task.resolve(data.data);
    };
    this.worker.onerror = (event) => {
      for (const task of this.tasks.values())
        task.reject(new Error(event.message || "World worker failed."));
      this.tasks.clear();
    };
  }

  private request<T>(
    type: WorkerRequest["type"],
    input: WorkerRequest["input"],
  ): Promise<T> {
    if (this.disposed)
      return Promise.reject(new Error("World worker was disposed."));
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      this.tasks.set(id, { resolve: (value) => resolve(value as T), reject });
      this.worker.postMessage({ id, type, input } satisfies WorkerRequest);
    });
  }

  build(input: BuildInput): Promise<BakedChunk> {
    return this.request("build", input);
  }
  decodeDem(input: {
    blob: Blob;
    x: number;
    y: number;
    z: number;
  }): Promise<DemGrid> {
    return this.request("dem", input);
  }
  decodeVector(input: VectorTileInput): Promise<LandFeature[]> {
    return this.request("vector", input);
  }

  dispose(): void {
    this.disposed = true;
    this.worker.terminate();
    for (const task of this.tasks.values())
      task.reject(new Error("World worker was disposed."));
    this.tasks.clear();
  }
}
