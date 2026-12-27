export interface SpeechAlternativeLike {
  transcript: string;
}

export interface SpeechResultLike {
  isFinal?: boolean;
  length: number;
  [index: number]: SpeechAlternativeLike;
}

export interface SpeechResultListLike {
  length: number;
  [index: number]: SpeechResultLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: SpeechResultListLike;
}

export interface SpeechRecognitionErrorEventLike {
  error?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

type SpeechScope = {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
};

export function resolveSpeechRecognitionCtor(scope?: SpeechScope): SpeechRecognitionCtor | null {
  const target = scope ?? (typeof window !== 'undefined' ? (window as unknown as SpeechScope) : undefined);
  if (!target) return null;
  return target.SpeechRecognition ?? target.webkitSpeechRecognition ?? null;
}

export function extractSpeechTranscript(event: SpeechRecognitionEventLike): string {
  const parts: string[] = [];
  for (let index = 0; index < event.results.length; index += 1) {
    const alternative = event.results[index]?.[0];
    const text = alternative?.transcript?.trim();
    if (text) parts.push(text);
  }
  return parts.join('').trim();
}

export function speechErrorMessage(code?: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return '麦克风权限被拒绝，请在浏览器设置中允许后重试';
    case 'no-speech':
      return '没有检测到语音，请靠近麦克风后重试';
    case 'audio-capture':
      return '未检测到可用麦克风';
    case 'network':
      return '语音识别服务网络不可用，请稍后重试';
    case 'aborted':
      return '语音识别已取消';
    default:
      return '语音识别失败，请重试';
  }
}
