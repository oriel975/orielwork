const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const [B, mode, out, ...rest] = process.argv.slice(2);
(async () => {
  const TL = JSON.parse(fs.readFileSync(path.join(B, 'timeline.json'), 'utf8'));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 540, height: 960 }, deviceScaleFactor: mode === 'stills' ? 1 : 2 });
  await page.goto('file://' + path.resolve(B, 'video.html'));
  await page.evaluate(async () => { await document.fonts.load('700 20px Rubik', 'אב'); await document.fonts.load('500 20px Rubik', 'אב'); await document.fonts.load('400 20px Rubik', 'אב'); await document.fonts.ready; });
  await page.evaluate(tl => window.init(tl), TL);
  if (mode === 'stills') {
    fs.mkdirSync(out, { recursive: true });
    for (const t of rest.map(Number)) { await page.evaluate(t => window.render(t), t); await page.screenshot({ path: path.join(out, `f_${String(t).padStart(6, '0')}.png`) }); }
  } else {
    const n = Math.round(TL.total * TL.fps);
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(TL.fps), '-c:v', 'mjpeg', '-i', '-', '-i', path.join(B, 'audio.wav'),
      '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', '-shortest', out], { stdio: ['pipe', 'inherit', 'inherit'] });
    const t0 = Date.now();
    for (let f = 0; f < n; f++) {
      await page.evaluate(t => window.render(t), f / TL.fps);
      const buf = await page.screenshot({ type: 'jpeg', quality: 94 });
      if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
      if (f % 300 === 0) console.log(`frame ${f}/${n} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
    ff.stdin.end(); await new Promise(r => ff.on('close', r));
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
