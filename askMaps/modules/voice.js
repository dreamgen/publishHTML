export class VoiceController {
  constructor() {
    this.recognition = null;
    this.isListening = false;
    this.isSpeaking = false;
    this.continuousMode = false;
    this.consecutiveNoSpeechCount = 0;
    this.autoRestartTimer = null;
    this.callbacks = {};
    this.lastFinalTranscript = '';
  }

  isSttSupported() {
    return Boolean(globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition);
  }

  isTtsSupported() {
    return Boolean(globalThis.speechSynthesis && globalThis.SpeechSynthesisUtterance);
  }

  getChineseVoices() {
    if (!this.isTtsSupported()) return [];
    const voices = globalThis.speechSynthesis.getVoices() || [];
    const zh = voices.filter((v) => /zh|cmn|taiwan|mandarin/i.test(v.lang || v.name));
    zh.sort((a, b) => {
      const aTw = /tw/i.test(a.lang) ? 0 : 1;
      const bTw = /tw/i.test(b.lang) ? 0 : 1;
      return aTw - bTw;
    });
    return zh.length ? zh : voices.slice(0, 12);
  }

  setContinuousMode(enabled) {
    this.continuousMode = Boolean(enabled);
    if (!this.continuousMode && this.autoRestartTimer) {
      clearTimeout(this.autoRestartTimer);
      this.autoRestartTimer = null;
    }
  }

  startListening({ onInterim, onFinal, onStateChange, onError } = {}) {
    if (!this.isSttSupported()) {
      onError?.('此瀏覽器不支援語音輸入（建議使用 Chrome、Edge 或 Safari）');
      return false;
    }

    if (this.autoRestartTimer) {
      clearTimeout(this.autoRestartTimer);
      this.autoRestartTimer = null;
    }

    // Barge-in: cancel TTS before starting mic so microphone never picks up AI speech
    if (this.isSpeaking) {
      this.stopSpeaking();
    }

    this.callbacks = { onInterim, onFinal, onStateChange, onError };
    this.stopListening({ silent: true });

    const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    const rec = new SR();
    rec.lang = 'zh-TW';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    this.lastFinalTranscript = '';
    let gotFinal = false;

    rec.onstart = () => {
      this.isListening = true;
      onStateChange?.('listening');
    };

    rec.onresult = (event) => {
      let interim = '';
      let finalStr = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const text = res[0]?.transcript || '';
        if (res.isFinal) finalStr += text;
        else interim += text;
      }

      if (interim) {
        onInterim?.(interim.trim());
      }
      if (finalStr.trim()) {
        gotFinal = true;
        this.consecutiveNoSpeechCount = 0;
        this.lastFinalTranscript = finalStr.trim();
        onFinal?.(this.lastFinalTranscript);
      }
    };

    rec.onerror = (event) => {
      const code = event?.error || 'unknown';
      this.isListening = false;
      onStateChange?.('idle');

      if (code === 'aborted') return;
      if (code === 'no-speech') {
        this.consecutiveNoSpeechCount++;
        if (this.continuousMode && this.consecutiveNoSpeechCount < 2) {
          onInterim?.('未偵測到語音，將再次聆聽…');
          this.autoRestartTimer = setTimeout(() => {
            if (this.continuousMode) this.startListening(this.callbacks);
          }, 700);
        } else {
          this.continuousMode = false;
          onError?.('連續兩次未偵測到語音，已暫停連續對話模式。');
        }
        return;
      }
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this.continuousMode = false;
        onError?.('麥克風權限被拒絕，請至瀏覽器網站設定開啟麥克風權限。');
        return;
      }
      onError?.(`語音辨識發生錯誤：${code}`);
    };

    rec.onend = () => {
      this.isListening = false;
      onStateChange?.('idle');
      if (!gotFinal && !this.lastFinalTranscript) {
        onInterim?.('');
      }
    };

    this.recognition = rec;
    try {
      rec.start();
      return true;
    } catch (err) {
      this.isListening = false;
      onStateChange?.('idle');
      onError?.(`無法啟動麥克風：${err?.message || '未知錯誤'}`);
      return false;
    }
  }

  stopListening({ silent = false } = {}) {
    if (this.autoRestartTimer) {
      clearTimeout(this.autoRestartTimer);
      this.autoRestartTimer = null;
    }
    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
    this.isListening = false;
    if (!silent) {
      this.callbacks.onStateChange?.('idle');
    }
  }

  speak(text, { rate = 1.05, voiceURI = '', onStart, onEnd, onError } = {}) {
    const clean = String(text || '').trim();
    if (!clean || !this.isTtsSupported()) {
      onEnd?.();
      return false;
    }

    if (this.isListening) {
      this.stopListening({ silent: true });
    }
    globalThis.speechSynthesis.cancel();

    const utter = new globalThis.SpeechSynthesisUtterance(clean);
    utter.lang = 'zh-TW';
    utter.rate = Math.min(2.0, Math.max(0.6, Number(rate) || 1.05));

    const voices = this.getChineseVoices();
    if (voiceURI) {
      const picked = voices.find((v) => v.voiceURI === voiceURI);
      if (picked) utter.voice = picked;
    } else if (voices.length) {
      utter.voice = voices[0];
    }

    utter.onstart = () => {
      this.isSpeaking = true;
      onStart?.();
    };

    utter.onend = () => {
      this.isSpeaking = false;
      onEnd?.();
    };

    utter.onerror = () => {
      this.isSpeaking = false;
      onError?.();
      onEnd?.();
    };

    globalThis.speechSynthesis.speak(utter);
    return true;
  }

  stopSpeaking() {
    if (this.autoRestartTimer) {
      clearTimeout(this.autoRestartTimer);
      this.autoRestartTimer = null;
    }
    if (this.isTtsSupported()) {
      globalThis.speechSynthesis.cancel();
    }
    this.isSpeaking = false;
  }

  onResponseReadyForSpeech(voiceText, settings, listenCallbacks) {
    const shouldSpeak = Boolean(settings?.autoSpeak || this.continuousMode);
    if (!shouldSpeak) return;

    const triggerNextListen = () => {
      if (!this.continuousMode) return;
      this.autoRestartTimer = setTimeout(() => {
        if (this.continuousMode && !this.isListening && !this.isSpeaking) {
          this.startListening(listenCallbacks);
        }
      }, 650);
    };

    if (voiceText && this.isTtsSupported()) {
      this.speak(voiceText, {
        rate: settings?.speechRate || 1.05,
        voiceURI: settings?.voiceURI || '',
        onStart: () => listenCallbacks?.onSpeakingChange?.(true),
        onEnd: () => {
          listenCallbacks?.onSpeakingChange?.(false);
          triggerNextListen();
        },
        onError: () => {
          listenCallbacks?.onSpeakingChange?.(false);
        },
      });
    } else {
      triggerNextListen();
    }
  }
}
