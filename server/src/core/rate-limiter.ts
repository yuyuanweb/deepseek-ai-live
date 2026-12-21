/** 滑动窗口限流：窗口内最多 limit 次 */
export class SlidingWindowLimiter {
  private hits: number[] = [];

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  isLimited(now = Date.now()): boolean {
    this.hits = this.hits.filter((t) => now - t < this.windowMs);
    return this.hits.length >= this.limit;
  }

  tryAcquire(now = Date.now()): boolean {
    if (this.isLimited(now)) return false;
    this.hits.push(now);
    return true;
  }
}
