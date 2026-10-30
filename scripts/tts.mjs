// Server-side neural voice for the phone. Kokoro runs here on the PC (local, free, no text leaves the machine) and the phone
// plays the audio, which is far more natural than the iPhone's built-in voice and too heavy to run on the phone itself.
const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX'
const VOICE = process.env.AARVIS_VOICE ?? 'bm_george'
const maxCached = 40

export function createTts() {
  let model = null
  let loading = null
  let queue = Promise.resolve()
  const cache = new Map()

  function load() {
    if (!loading) {
      loading = import('kokoro-js')
        .then(({ KokoroTTS }) => KokoroTTS.from_pretrained(MODEL_ID, { dtype: 'q8', device: 'cpu' }))
        .then(async (loaded) => {
          await loaded.generate('Ready.', { voice: VOICE })
          model = loaded
          console.log(`[tts] Kokoro ready (${VOICE})`)
          return loaded
        })
        .catch((error) => {
          loading = null
          throw error
        })
    }
    return loading
  }

  // Generation is CPU heavy, so requests are served one at a time; repeated phrases come from a small cache.
  function synthesize(text) {
    const key = text
    const hit = cache.get(key)
    if (hit) return Promise.resolve(hit)
    const job = queue.then(async () => {
      const tts = await load()
      const audio = await tts.generate(text, { voice: VOICE, speed: 0.95 })
      const wav = Buffer.from(audio.toWav())
      cache.set(key, wav)
      if (cache.size > maxCached) cache.delete(cache.keys().next().value)
      return wav
    })
    queue = job.catch(() => undefined)
    return job
  }

  return { synthesize, warm: () => load().catch((error) => console.error('[tts] Kokoro could not start:', error.message)), ready: () => Boolean(model) }
}
