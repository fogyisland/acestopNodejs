/** 全页共享一个 AudioContext：多个播放器复用同一个音频上下文，避免触发浏览器的上下文数量上限 */
let sharedContext: AudioContext | null = null;

export function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') return null;
  if (sharedContext === null || sharedContext.state === 'closed') {
    try {
      sharedContext = new window.AudioContext();
    } catch (caught) {
      console.warn('无法初始化音频上下文，电平显示将保持静止', caught);
      return null;
    }
  }
  return sharedContext;
}

export function resumeSharedAudioContext(context: AudioContext): void {
  if (context.state === 'suspended') {
    void context.resume().catch((error: unknown) => console.warn('恢复音频上下文失败', error));
  }
}
