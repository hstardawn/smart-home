import { describe, expect, it } from 'vitest';
import {
  extractSpeechTranscript,
  resolveSpeechRecognitionCtor,
  speechErrorMessage,
} from '../speechRecognition';

describe('speech recognition helpers', () => {
  it('prefers standard SpeechRecognition and falls back to webkitSpeechRecognition', () => {
    class Standard {}
    class Webkit {}
    expect(resolveSpeechRecognitionCtor({ SpeechRecognition: Standard as never, webkitSpeechRecognition: Webkit as never })).toBe(Standard);
    expect(resolveSpeechRecognitionCtor({ webkitSpeechRecognition: Webkit as never })).toBe(Webkit);
    expect(resolveSpeechRecognitionCtor({})).toBeNull();
  });

  it('extracts combined transcript from result list', () => {
    const event = {
      resultIndex: 0,
      results: {
        length: 2,
        0: { length: 1, 0: { transcript: ' 打开客厅 ' } },
        1: { length: 1, 0: { transcript: '主灯' } },
      },
    };
    expect(extractSpeechTranscript(event)).toBe('打开客厅主灯');
  });

  it('maps browser speech errors to readable Chinese messages', () => {
    expect(speechErrorMessage('not-allowed')).toContain('麦克风权限');
    expect(speechErrorMessage('no-speech')).toContain('没有检测到语音');
    expect(speechErrorMessage('network')).toContain('网络不可用');
    expect(speechErrorMessage('unknown')).toContain('失败');
  });
});
