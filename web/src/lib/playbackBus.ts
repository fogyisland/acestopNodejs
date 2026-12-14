type PlaybackListener = (playingId: string) => void;

const listeners = new Set<PlaybackListener>();

/** 某个播放器开始播放时广播，其他播放器收到后暂停，保证同一时间只有一条音频在响 */
export function announcePlay(playingId: string): void {
  for (const listener of listeners) {
    listener(playingId);
  }
}

export function subscribePlayback(listener: PlaybackListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
