export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/** 提交任务时保存的请求摘要，用于历史展示与参数复用 */
export interface TaskRequestSummary {
  taskType: string;
  prompt: string;
  lyrics: string;
  sampleQuery: string;
  model: string;
  thinking: boolean;
  batchSize: number | null;
  audioDuration: number | null;
  audioFormat: string | null;
  hasReferenceAudio: boolean;
  hasSrcAudio: boolean;
}

export interface OutputMetas {
  bpm: number | null;
  duration: number | null;
  genres: string;
  keyScale: string;
  timeSignature: string;
}

/** 单条生成结果（一个任务在 batch_size > 1 时会有多条） */
export interface GenerationOutput {
  index: number;
  audioId: string;
  audioPath: string;
  status: number;
  createTime: number;
  prompt: string;
  lyrics: string;
  metas: OutputMetas;
  generationInfo: string;
  seedValue: string;
  lmModel: string;
  ditModel: string;
}

export interface StoredTask {
  taskId: string;
  createdAt: number;
  updatedAt: number;
  status: TaskStatus;
  queuePosition: number | null;
  stage: string | null;
  progress: number | null;
  request: TaskRequestSummary;
  outputs: GenerationOutput[];
  error: string | null;
}

/** 对外返回的任务视图：不暴露上游文件路径，只给出平台自己的音频地址 */
export interface TaskOutputView {
  index: number;
  audioUrl: string;
  status: number;
  createTime: number;
  prompt: string;
  lyrics: string;
  metas: OutputMetas;
  generationInfo: string;
  seedValue: string;
  lmModel: string;
  ditModel: string;
}

export interface TaskView {
  taskId: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  queuePosition: number | null;
  stage: string | null;
  progress: number | null;
  request: TaskRequestSummary;
  outputs: TaskOutputView[];
  error: string | null;
}
