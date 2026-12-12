import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
try {
  const page = await browser.newPage();
  await page.goto(process.env.BASE_URL || 'http://127.0.0.1:5173/');
  for (const sampleRate of [44100, 48000, 96000]) {
    const result = await page.evaluate(async (sampleRate) => {
      const audio = await import(`/src/core/audio.js?offline-audio-check=${sampleRate}`);
      const context = new OfflineAudioContext(2, sampleRate * 4, sampleRate);
      audio.setup({ getListener: () => ({ context }) });
      await audio.fadeInAmbience('amb_ward', 0);
      const buffer = await context.startRendering();
      let sum = 0;
      let difference = 0;
      let peak = 0;
      let count = 0;
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const data = buffer.getChannelData(channel);
        for (let i = sampleRate; i < data.length; i++) {
          sum += data[i] ** 2;
          difference += (data[i] - data[i - 1]) ** 2;
          peak = Math.max(peak, Math.abs(data[i]));
          count++;
        }
      }
      return { sampleRate, rmsDbFS: 10 * Math.log10(sum / count), peak,
        differenceRatio: Math.sqrt(difference / sum) };
    }, sampleRate);
    // Check the rendered output, including the normal ambience and master buses.
    assert.ok(Number.isFinite(result.rmsDbFS) && result.rmsDbFS < -32, JSON.stringify(result));
    assert.ok(result.rmsDbFS > -65 && result.peak < 0.1, JSON.stringify(result));
    assert.ok(result.differenceRatio < 0.15, JSON.stringify(result));
    console.log(JSON.stringify(result));
  }
} finally {
  await browser.close();
}
