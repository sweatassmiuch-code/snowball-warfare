// Turns rendered gameplay frames into a finished portrait short:
// blurred backdrop, gameplay window, hook + caption via libass, CTA card, music.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const FF = process.env.FFMPEG || '.tools/ffmpeg';
const FRAMES = process.env.OUT_DIR || 'tools/shorts/frames';
const OUT = process.env.VIDEO_DIR || 'tools/shorts/videos';
const MUSIC = 'public/assets/music/radio';
const FONTS = '.tools/fonts';
const FPS = 30;
const CTA_LEN = 2.8;

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync('tools/shorts/overlays', { recursive: true });
fs.mkdirSync(FONTS, { recursive: true });
for (const f of ['anton-400.ttf', 'barlow-condensed-700.ttf']) {
  const dst = path.join(FONTS, f);
  if (!fs.existsSync(dst)) fs.copyFileSync(path.join('.tools', f), dst);
}

const HEADER = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hook,Anton,104,&H00FFFFFF,&H00FFFFFF,&H00101828,&H00101828,0,0,0,0,100,100,1,0,1,7,5,8,58,58,120,1
Style: Cap,Barlow Condensed,58,&H00101A28,&H00101A28,&H00FFFFFF,&H00FFFFFF,0,0,0,0,100,100,1,0,3,26,0,2,56,56,120,1
Style: CtaKick,Barlow Condensed,42,&H00FFD9B0,&H00FFD9B0,&H000B1622,&H000B1622,0,0,0,0,100,100,6,0,1,0,0,5,60,60,0,1
Style: CtaBig,Anton,190,&H00FFFFFF,&H00FFFFFF,&H000B1622,&H000B1622,0,0,0,0,100,100,2,0,1,10,10,5,40,40,0,1
Style: CtaMid,Anton,74,&H00FFFFFF,&H00FFFFFF,&H000B1622,&H000B1622,0,0,0,0,100,100,2,0,1,6,6,5,40,40,0,1
Style: CtaSmall,Barlow Condensed,44,&H00D8F0FF,&H00D8F0FF,&H000B1622,&H000B1622,0,0,0,0,100,100,3,0,1,0,0,5,40,40,0,1
Style: CtaBadge,Anton,58,&H00101A28,&H00101A28,&H0014A5FF,&H0014A5FF,0,0,0,0,100,100,3,0,3,24,0,5,40,40,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

// ASS wants a hard line break spelled \N and no commas outside overrides.
const ass = (s) => String(s).replace(/\r?\n/g, '\\N');

const hookAss = (clip, dur) => HEADER + [
  `Dialogue: 0,0:00:00.00,${ts(dur)},Hook,,0,0,0,,{\\fad(180,160)}${ass(clip.hook.toUpperCase())}`,
  clip.caption ? `Dialogue: 0,0:00:00.35,${ts(dur)},Cap,,0,0,0,,{\\fad(200,160)}${ass(clip.caption)}` : ''
].filter(Boolean).join('\n') + '\n';

const ctaAss = () => HEADER + [
  `Dialogue: 0,0:00:00.00,0:00:02.80,CtaKick,,0,0,0,,{\\fad(200,0)\\pos(540,430)}SNOWBALL FIGHT · ONE HIT · NO HEALTH BARS`,
  `Dialogue: 0,0:00:00.08,0:00:02.80,CtaBig,,0,0,0,,{\\fad(200,0)\\pos(540,700)}SNOWDOWN`,
  `Dialogue: 0,0:00:00.16,0:00:02.80,CtaMid,,0,0,0,,{\\fad(200,0)\\pos(540,900)}PLAY NOW IN YOUR BROWSER`,
  `Dialogue: 0,0:00:00.24,0:00:02.80,CtaSmall,,0,0,0,,{\\fad(200,0)\\pos(540,990)}FREE · NO DOWNLOAD · 30 SECONDS TO START`,
  `Dialogue: 0,0:00:00.34,0:00:02.80,CtaBadge,,0,0,0,,{\\fad(200,0)\\pos(540,1180)}LINK IN BIO`
].join('\n') + '\n';

function ts(sec) {
  const m = Math.floor(sec / 60), s = (sec % 60).toFixed(2).padStart(5, '0');
  return `0:${String(m).padStart(2, '0')}:${s}`;
}

const clips = JSON.parse(process.env.CLIPS || '[]');

for (const clip of clips) {
  const t0 = Date.now();
  const dir = path.join(FRAMES, clip.id);
  const count = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).length : 0;
  if (!count) { console.log('skip (no frames)', clip.id); continue; }

  const run = count / FPS;
  const hookFile = path.resolve(`tools/shorts/overlays/${clip.id}_hook.ass`);
  const ctaFile = path.resolve(`tools/shorts/overlays/${clip.id}_cta.ass`);
  fs.writeFileSync(hookFile, hookAss(clip, run));
  fs.writeFileSync(ctaFile, ctaAss());

  const out = path.join(OUT, `${clip.id}.mp4`);
  const music = path.join(MUSIC, clip.music || 'jingle-bells.mp3');
  const total = run + CTA_LEN;

  const filter = [
    `[0:v]scale=1080:608:flags=lanczos,setsar=1[fg]`,
    `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=42:2,eq=brightness=-0.14:saturation=0.8[bg0]`,
    `[bg0][fg]overlay=0:656:shortest=1[base]`,
    `[base]subtitles='${hookFile}':fontsdir='${path.resolve(FONTS)}'[v1]`,
    `[1:v]vignette=PI/4,subtitles='${ctaFile}':fontsdir='${path.resolve(FONTS)}',setsar=1,format=yuv420p[cta]`,
    `[v1][cta]concat=n=2:v=1:a=0[vout]`,
    `[2:a]volume=0.6,afade=t=in:st=0:d=0.5,afade=t=out:st=${(total - 1.1).toFixed(2)}:d=1.1[aout]`
  ].join(';');

  execFileSync(FF, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-framerate', String(FPS), '-i', path.join(dir, 'f_%04d.jpg'),
    '-f', 'lavfi', '-t', String(CTA_LEN), '-i', 'color=c=0x12283c:s=1080x1920:r=30',
    '-stream_loop', '-1', '-t', String(total), '-i', music,
    '-filter_complex', filter,
    '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
    '-r', String(FPS), '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart',
    out
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  console.log(new Date().toISOString().slice(11, 19), 'composed', clip.id,
    (fs.statSync(out).size / 1e6).toFixed(2) + 'MB', ((Date.now() - t0) / 1000).toFixed(0) + 's');
}
