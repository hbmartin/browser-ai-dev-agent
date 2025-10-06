export type QueueTask<T> = () => Promise<T>;

export class ProjectQueue {
  private readonly tasks: Array<QueueTask<unknown>> = [];
  private running = false;

  enqueue<T>(task: QueueTask<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const wrapped = async () => {
        try {
          const result = await task();
          resolve(result);
        } catch (error) {
          reject(error);
        }
      };
      this.tasks.push(wrapped);
      void this.drain();
    });
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    while (this.tasks.length) {
      const next = this.tasks.shift();
      if (!next) continue;
      try {
        await next();
      } catch (error) {
        // Already handled via reject inside enqueue.
      }
    }
    this.running = false;
  }
}
