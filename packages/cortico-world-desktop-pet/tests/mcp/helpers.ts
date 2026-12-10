/**
 * 一个只收集日志的 `Logger`，测试用它断言某个服务被记了一条 warn。
 * `child(area)` 的日志记在 `warns`/`infos` 里，带同样的区域前缀可查。
 */
import type { Logger } from 'cortico/core/types.ts';

export class RecordingLogger implements Logger {
  readonly warns: string[] = [];
  readonly infos: string[] = [];
  readonly errors: string[] = [];

  constructor(private readonly area = '') {}

  child(area: string): Logger {
    return new RecordingLogger(this.area ? `${this.area}.${area}` : area);
  }

  private tag(msg: string): string {
    return this.area ? `${this.area}: ${msg}` : msg;
  }

  trace(): void {}
  debug(): void {}
  info(msg: string): void {
    this.infos.push(this.tag(msg));
  }
  warn(msg: string): void {
    this.warns.push(this.tag(msg));
  }
  error(msg: string): void {
    this.errors.push(this.tag(msg));
  }
  emit(): void {}
}
