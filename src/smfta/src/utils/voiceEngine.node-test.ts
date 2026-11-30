import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BilingualSpeechPlayer,
  accumulateSpeechResults,
  extractReadySpeechChunks,
  formatTextForNaturalSpeech,
  requestGeminiFemaleSpeech,
  resolveTtsVoicePersona,
  softLimitPcmSamples,
  splitTextForSpeech,
  streamGeminiPcmSpeech,
} from './voiceEngine';

test('formatTextForNaturalSpeech strips markdown, code blocks, and file tags cleanly', () => {
  const input =
    '<think>internal reasoning</think> **Hello**! Check [my site](https://example.com) and ```js\nconsole.log(1)\n``` <file path="app.tsx" type="tsx">const x = 1;</file>';
  const out = formatTextForNaturalSpeech(input);
  assert.equal(out.includes('internal reasoning'), false);
  assert.equal(out.includes('console.log'), false);
  assert.equal(out.includes('**'), false);
  assert.ok(out.includes('Hello! Check my site'));
  assert.ok(out.includes('I have created that file for you.'));
});

test('formatTextForNaturalSpeech preserves long text up to 8000 chars by default', () => {
  const longText = 'বাংলাদেশ একটি সুন্দর দেশ। '.repeat(200);
  const out = formatTextForNaturalSpeech(longText);
  assert.ok(out.length > 3000);
  assert.ok(out.length <= 8000);
});

test('splitTextForSpeech splits Bengali and English text along sentence boundaries within maxLen including 900', () => {
  const mixed =
    'প্রথম বাক্যটি এখানে শেষ হচ্ছে। দ্বিতীয় বাক্যটি আরেকটু বড়, যাতে দুটি বাক্য মিলে একশো বিশ অক্ষরের বেশি হয় এবং পরের অংশ আলাদা টুকরো হয়। ' +
    'This is the third sentence in English, which also carries plenty of words! And here is a fourth question? Final short line.';
  const chunks = splitTextForSpeech(mixed, 120);
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 120, `chunk exceeded 120 chars: ${chunk.length}`);
  }
  assert.equal(chunks.join(' ').replace(/\s+/g, ' ').trim(), mixed.replace(/\s+/g, ' ').trim());

  const longParagraph = 'This is a long natural paragraph sentence that repeats smoothly. '.repeat(25);
  const largeChunks = splitTextForSpeech(longParagraph, 900);
  assert.equal(largeChunks.length, 2);
  for (const chunk of largeChunks) {
    assert.ok(chunk.length <= 900, `chunk exceeded 900 chars: ${chunk.length}`);
  }

  const noPunct = 'word '.repeat(80).trim();
  const wrapped = splitTextForSpeech(noPunct, 100);
  assert.ok(wrapped.length >= 4);
  for (const piece of wrapped) {
    assert.ok(piece.length <= 100);
  }
});

test('accumulateSpeechResults deduplicates repeated/cumulative finals and overlapping interim segments', () => {
  const androidContinuous = [
    { isFinal: true, 0: { transcript: 'hello' } },
    { isFinal: true, 0: { transcript: 'hello world' } },
    { isFinal: true, 0: { transcript: 'world' } },
    { isFinal: false, 0: { transcript: 'hello world how are you' } },
  ];
  const res1 = accumulateSpeechResults(androidContinuous, '');
  assert.equal(res1.finalPrefix, 'hello world');
  assert.equal(res1.interimText, 'how are you');
  assert.equal(res1.liveTranscript, 'hello world how are you');

  const res2 = accumulateSpeechResults(
    [
      { isFinal: true, 0: { transcript: 'hello world' } },
      { isFinal: false, 0: { transcript: 'next sentence' } },
    ],
    'hello world'
  );
  assert.equal(res2.finalPrefix, 'hello world');
  assert.equal(res2.interimText, 'next sentence');
  assert.equal(res2.liveTranscript, 'hello world next sentence');
});

test('extractReadySpeechChunks emits short first sentence immediately while still streaming', () => {
  const partial1 = 'এই তো, বেশ ভালো আছি! তোমার';
  const step1 = extractReadySpeechChunks(partial1, 0, false);
  assert.deepEqual(step1.chunks, ['এই তো, বেশ ভালো আছি!']);
  assert.ok(step1.nextCursor > 0 && step1.nextCursor < partial1.length);

  const partial2 = 'এই তো, বেশ ভালো আছি! তোমার দিনকাল কেমন যাচ্ছে? আজ কী নিয়ে কথা';
  const step2 = extractReadySpeechChunks(partial2, step1.nextCursor, false);
  assert.deepEqual(step2.chunks, ['তোমার দিনকাল কেমন যাচ্ছে?']);

  const finalFull = 'এই তো, বেশ ভালো আছি! তোমার দিনকাল কেমন যাচ্ছে? আজ কী নিয়ে কথা বলব?';
  const step3 = extractReadySpeechChunks(finalFull, step2.nextCursor, true);
  assert.deepEqual(step3.chunks, ['আজ কী নিয়ে কথা বলব?']);
  assert.equal(step3.nextCursor, formatTextForNaturalSpeech(finalFull, 12000).length);

  // Never split decimal numbers mid-stream
  const decimalStream = 'The value is 3.14 right now and growing steadily.';
  const decOut = extractReadySpeechChunks(decimalStream, 0, false);
  assert.deepEqual(decOut.chunks, ['The value is 3.14 right now and growing steadily.']);

  // Emit long unpunctuated first clause quickly instead of stalling until 240 chars
  const longClause =
    'আজকের আবহাওয়া বেশ চমৎকার, আর বিকেলের বাতাসে নদীর পাড়ে হাঁটতে হাঁটতে গল্প করতে বেশ ভালো লাগবে বলে মনে হচ্ছে';
  const clauseStep = extractReadySpeechChunks(longClause, 0, false);
  assert.equal(clauseStep.chunks[0], 'আজকের আবহাওয়া বেশ চমৎকার,');
});

test('requestGeminiFemaleSpeech surfaces integrationRequired when server key missing (503)', async () => {
  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        ok: false,
        modelUsed: 'none',
        integrationRequired: true,
        error: 'Integration required: Server GEMINI_API_KEY needed.',
      }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    )) as unknown as typeof fetch;

  const res = await requestGeminiFemaleSpeech({
    text: 'Hello there!',
    voiceName: 'Kore',
    fetchImpl: mockFetch,
  });

  assert.equal(res.ok, false);
  assert.equal(res.modelUsed, 'none');
  assert.equal(res.integrationRequired, true);
  assert.match(res.error || '', /Integration required/);
});

test('requestGeminiFemaleSpeech returns WAV base64 and modelUsed when server succeeds', async () => {
  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        ok: true,
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        voiceName: 'Zephyr',
        modelUsed: 'gemini-3.8-flash-lite-tts',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as unknown as typeof fetch;

  const res = await requestGeminiFemaleSpeech({
    text: 'Good afternoon!',
    voiceName: 'Zephyr',
    fetchImpl: mockFetch,
  });

  assert.equal(res.ok, true);
  assert.equal(res.audioBase64, 'UklGRg==');
  assert.equal(res.voiceName, 'Zephyr');
  assert.equal(res.modelUsed, 'gemini-3.8-flash-lite-tts');
});

test('streamGeminiPcmSpeech returns X-Voice-Model-Used header and fallback JSON modelUsed', async () => {
  const pcmBytes = new Uint8Array(4800);
  const mockStreamFetch = (async () =>
    new Response(pcmBytes, {
      status: 200,
      headers: {
        'Content-Type': 'audio/pcm; rate=24000; channels=1; encoding=signed-int',
        'X-Voice-Sample-Rate': '24000',
        'X-Voice-Model-Used': 'gemini-3.8-live',
      },
    })) as unknown as typeof fetch;

  let receivedChunks = 0;
  const okRes = await streamGeminiPcmSpeech({
    text: 'Testing streaming PCM.',
    voiceName: 'Kore',
    fetchImpl: mockStreamFetch,
    onPcmChunk: () => {
      receivedChunks += 1;
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.receivedAudio, true);
  assert.equal(okRes.modelUsed, 'gemini-3.8-live');
  assert.ok(receivedChunks >= 1);

  const mockJsonFallbackFetch = (async () =>
    new Response(
      JSON.stringify({
        ok: false,
        retryUnaryTts: true,
        modelUsed: 'none',
        error: 'Model unavailable',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as unknown as typeof fetch;

  const failRes = await streamGeminiPcmSpeech({
    text: 'Testing fallback.',
    voiceName: 'Kore',
    fetchImpl: mockJsonFallbackFetch,
    onPcmChunk: () => {},
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.modelUsed, 'none');
});

test('softLimitPcmSamples applies turn-start fade-in and analog soft peak limiting', () => {
  const raw = new Float32Array(120);
  raw.fill(0.99);
  const smoothed = softLimitPcmSamples(raw, 2.5, 24000);
  assert.equal(smoothed.length, raw.length);
  // First sample starts cleanly at 0 (no onset click)
  assert.equal(smoothed[0], 0);
  // Subsequent peak values are softly limited below clipping (<= 0.98)
  assert.ok(smoothed[119]! > 0.85 && smoothed[119]! <= 0.98);

  // Without fade-in (streaming continuation chunks), early sample is preserved with peak limiting
  const cont = softLimitPcmSamples(raw, 0, 24000);
  assert.ok(cont[0]! > 0.85 && cont[0]! <= 0.98);
});

test('resolveTtsVoicePersona syncs Kore (default), Zephyr, and male personas cleanly', () => {
  assert.equal(resolveTtsVoicePersona('default'), 'Kore');
  assert.equal(resolveTtsVoicePersona('bengali_female'), 'Kore');
  assert.equal(resolveTtsVoicePersona('english_us_female'), 'Zephyr');
  assert.equal(resolveTtsVoicePersona('Zephyr'), 'Zephyr');
  assert.equal(resolveTtsVoicePersona('Puck'), 'Puck');
  assert.equal(resolveTtsVoicePersona('default', 'Charon'), 'Charon');
});

test('splitTextForSpeech caps browser fallback segments to <=170 chars', () => {
  const longText = 'বাংলা ও ইংরেজি মিশ্রিত দীর্ঘ অনুচ্ছেদ টেস্ট। '.repeat(12);
  const segs = splitTextForSpeech(longText, 170);
  assert.ok(segs.length >= 2);
  for (const seg of segs) {
    assert.ok(seg.length <= 170, `Segment exceeded 170 chars: ${seg.length}`);
  }
});

test('BilingualSpeechPlayer retries same voice once before fallback and flags backup voice', async () => {
  let calls = 0;
  let capturedVoice = '';
  const retryFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    const body = JSON.parse(String(init?.body || '{}'));
    capturedVoice = body.voiceName;
    if (calls === 1) {
      return new Response(JSON.stringify({ ok: false, error: 'temporary hiccup' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        ok: true,
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        voiceName: body.voiceName,
        modelUsed: 'gemini-3.8-live',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as unknown as typeof fetch;

  const player = new BilingualSpeechPlayer();
  const events: Array<{ status: string; isBackupVoice?: boolean; modelUsed?: string }> = [];
  const unsub = player.subscribe((st) =>
    events.push({ status: st.status, isBackupVoice: st.isBackupVoice, modelUsed: st.modelUsed })
  );

  // Stub minimal browser audio decode path isn't present in pure Node, so test retry + state before Audio play
  await new Promise<void>((resolve) => {
    player.speak({
      text: 'হ্যালো, কেমন আছেন?',
      msgId: 'test-1',
      voiceProfile: 'Zephyr',
      fetchImpl: retryFetch,
      onDone: resolve,
    });
  });
  unsub();

  assert.equal(calls, 2);
  assert.equal(capturedVoice, 'Zephyr');
  assert.ok(events.some((e) => e.modelUsed === 'gemini-3.8-live' && !e.isBackupVoice));

  // Now verify backup voice notice flag when server returns neural-voice-hd
  const backupFetch = (async () =>
    new Response(
      JSON.stringify({
        ok: true,
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        voiceName: 'Kore',
        modelUsed: 'neural-voice-hd',
        isBackupVoice: true,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as unknown as typeof fetch;

  const backupPlayer = new BilingualSpeechPlayer();
  const backupEvents: Array<{ isBackupVoice?: boolean; modelUsed?: string }> = [];
  backupPlayer.subscribe((st) =>
    backupEvents.push({ isBackupVoice: st.isBackupVoice, modelUsed: st.modelUsed })
  );

  await new Promise<void>((resolve) => {
    backupPlayer.speak({
      text: 'ব্যাকআপ পরীক্ষা।',
      msgId: 'test-2',
      voiceProfile: 'Kore',
      fetchImpl: backupFetch,
      onDone: resolve,
    });
  });

  assert.ok(backupEvents.some((e) => e.isBackupVoice === true && e.modelUsed === 'neural-voice-hd'));
});

test('BilingualSpeechPlayer cancels stale multi-chunk sessions cleanly without overlapping onDone calls', async () => {
  const firstLongText = `${'Sentence one fills a lot of characters. '.repeat(26)}Sentence two should never play after preemption.`;
  let staleDoneCalled = 0;
  let abortedSignals = 0;
  let resolveFirstFetch: ((res: Response) => void) | null = null;

  const raceFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.signal) {
      init.signal.addEventListener('abort', () => {
        abortedSignals += 1;
      });
    }
    if (!resolveFirstFetch) {
      return new Promise<Response>((resolve) => {
        resolveFirstFetch = resolve;
      });
    }
    return new Response(
      JSON.stringify({
        ok: true,
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        voiceName: 'Kore',
        modelUsed: 'gemini-3.8-live',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as unknown as typeof fetch;

  const player = new BilingualSpeechPlayer();
  player.speak({
    text: firstLongText,
    msgId: 'stale-msg',
    voiceProfile: 'Kore',
    fetchImpl: raceFetch,
    onDone: () => {
      staleDoneCalled += 1;
    },
  });

  let activeDoneCalled = 0;
  await new Promise<void>((resolve) => {
    player.speak({
      text: 'Active replacement turn.',
      msgId: 'active-msg',
      voiceProfile: 'Kore',
      fetchImpl: raceFetch,
      onDone: () => {
        activeDoneCalled += 1;
        resolve();
      },
    });
  });

  // Resolve the stalled first-session fetch afterwards — must be completely ignored
  if (resolveFirstFetch) {
    (resolveFirstFetch as (res: Response) => void)(
      new Response(JSON.stringify({ ok: false, error: 'late failure' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  }
  await new Promise((r) => setTimeout(r, 20));

  assert.ok(abortedSignals >= 1, 'Expected preempted session AbortController to abort');
  assert.equal(staleDoneCalled, 0, 'Stale preempted session must not invoke onDone');
  assert.equal(activeDoneCalled, 1, 'Replacement session must invoke onDone once');
});

test('streamGeminiPcmSpeech reports receivedAudio=true when the PCM stream dies mid-sentence', async () => {
  // Regression pin for the live-voice pipeline: when streaming already delivered
  // audio and then fails, the caller must know audio WAS heard so it does not
  // re-speak the same sentence via unary TTS (user would hear it twice).
  let errored = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(4800));
    },
    pull(controller) {
      if (!errored) {
        errored = true;
        controller.error(new Error('network reset'));
      }
    },
  });
  const mockFetch = (async () =>
    new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'audio/pcm; rate=24000; channels=1; encoding=signed-int',
        'X-Voice-Sample-Rate': '24000',
        'X-Voice-Model-Used': 'gemini-3.8-live',
      },
    })) as unknown as typeof fetch;

  let receivedChunks = 0;
  const res = await streamGeminiPcmSpeech({
    text: 'Testing mid-stream failure.',
    voiceName: 'Kore',
    fetchImpl: mockFetch,
    onPcmChunk: () => {
      receivedChunks += 1;
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.receivedAudio, true);
  assert.ok(receivedChunks >= 1, 'expected at least one PCM chunk before the failure');
});


