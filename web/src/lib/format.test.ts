import { describe, expect, it } from 'vitest';
import { formatClock, formatDuration, formatFileSize, formatPercent, formatSeconds } from './format';

describe('formatDuration', () => {
  it('把秒数格式化为 m:ss', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(9)).toBe('0:09');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(600)).toBe('10:00');
  });

  it('无有效值时返回占位符', () => {
    expect(formatDuration(null)).toBe('--:--');
    expect(formatDuration(undefined)).toBe('--:--');
    expect(formatDuration(-1)).toBe('--:--');
    expect(formatDuration(Number.NaN)).toBe('--:--');
  });
});

describe('formatClock', () => {
  it('当天只显示时间', () => {
    const timestamp = new Date(2026, 11, 11, 9, 5).getTime();
    const now = new Date(2026, 11, 11, 23, 0).getTime();
    expect(formatClock(timestamp, now)).toBe('今天 09:05');
  });

  it('其他日期显示月-日和时间', () => {
    const timestamp = new Date(2026, 11, 10, 8, 30).getTime();
    const now = new Date(2026, 11, 11, 9, 0).getTime();
    expect(formatClock(timestamp, now)).toBe('12-10 08:30');
  });
});

describe('其他格式化函数', () => {
  it('秒数保留一位小数', () => {
    expect(formatSeconds(8.5)).toBe('8.5 秒');
    expect(formatSeconds(null)).toBe('—');
  });

  it('进度百分比限制在 0-100', () => {
    expect(formatPercent(0.4)).toBe('40%');
    expect(formatPercent(1.5)).toBe('100%');
    expect(formatPercent(-0.2)).toBe('0%');
    expect(formatPercent(null)).toBe('0%');
  });

  it('文件大小使用合适的单位', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});
