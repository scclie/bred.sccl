import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import generateOG from '../../generate-og.mjs';
import { loadConfig } from '../../lib/config.mjs';

const config = loadConfig(new URL('../../../', import.meta.url).pathname);
// Isolated fixtures use a solid background unless they provide their own file.
config.og.background_image = '';
const example = { link: '/example/', title: 'Example title', description: 'Description', date: '2026-11-09' };

async function fixture(run) {
  const root = mkdtempSync(join(tmpdir(), 'bred-og-'));
  const previous = process.cwd();
  try {
    process.chdir(root);
    await run(root);
  } finally {
    process.chdir(previous);
    rmSync(root, { recursive: true, force: true });
  }
}

async function image(root, page = example) {
  const { data, info } = await sharp(join(root, 'assets/.cache/og-images', page.link.slice(1), 'og.png'))
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixel = (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
  const ink = (left, top, right, bottom) => {
    let count = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        if (pixel(x, y).some((v, i) => v !== [59, 66, 82][i])) count++;
      }
    }
    return count;
  };
  return { info, pixel, ink };
}

test('OG keeps 1200×630 background and moves compact branding and date to the right', async () => fixture(async root => {
  await generateOG({ config, model: { pages: [example] } });
  const { info, pixel, ink } = await image(root);
  assert.equal(info.width, 1200);
  assert.equal(info.height, 630);
  assert.deepEqual(pixel(0, 0), [59, 66, 82]);
  assert.equal(ink(0, 0, 600, 110), 0, 'header left free for background art');
  assert.ok(ink(700, 25, 1140, 85) > 0, 'compact branding on right');
  assert.ok(ink(950, 550, 1140, 600) > 0, 'date on right');
  assert.ok(ink(60, 550, 800, 600) > 0, 'page path on left');
}));

test('short titles leave room for more than two description lines', async () => fixture(async root => {
  const page = { ...example, description: 'Description text filling the available image space. '.repeat(30) };
  await generateOG({ config, model: { pages: [page] } });
  const { ink, pixel } = await image(root);
  assert.ok(ink(60, 440, 1140, 515) > 0, 'description uses lower available space');
  assert.equal(ink(0, 525, 1200, 545), 0, 'gap before footer');
  let white = false;
  for (let y = 110; y < 200; y++) {
    for (let x = 60; x < 700; x++) {
      if (pixel(x, y).every(v => v === 255)) white = true;
    }
  }
  assert.ok(white, 'article title is fully white');
}));

test('branding preserves two lines and aligns both to the right edge', async () => fixture(async root => {
  await generateOG({ config: { ...config, og: { ...config.og, site_name: 'scclie://\nnotes' } }, model: { pages: [example] } });
  const { ink } = await image(root);
  assert.ok(ink(900, 40, 1140, 75) > 0, 'first branding line');
  assert.ok(ink(900, 80, 1140, 115) > 0, 'second branding line');
  assert.ok(ink(1125, 40, 1140, 75) > 0, 'first line ends at right margin');
  assert.ok(ink(1125, 80, 1140, 115) > 0, 'second line ends at same margin');
  assert.equal(ink(1141, 25, 1200, 115), 0, 'branding stays inside right margin');
}));

test('date uses yellow at the shared footer font size', async () => fixture(async root => {
  await generateOG({ config, model: { pages: [example] } });
  const file = join(root, 'assets/.cache/og-images/example/og.png');
  const dateArea = { left: 980, top: 550, width: 160, height: 50 };
  const actual = await sharp(file).extract(dateArea).removeAlpha().raw().toBuffer();
  const expected = await sharp(Buffer.from(`<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg"><rect width="1200" height="630" fill="#3b4252"/><text x="1140" y="580" text-anchor="end" font-family="Cascadia Code" font-size="18px" fill="#ebcb8b">2026-11-09</text></svg>`))
    .extract(dateArea).removeAlpha().raw().toBuffer();
  assert.ok(actual.equals(expected), 'date renders in yellow at the footer font size');
}));

test('footer path is yellow and starts with a greater-than sign and a space', async () => fixture(async root => {
  await generateOG({ config, model: { pages: [example] } });
  const pathArea = { left: 60, top: 550, width: 800, height: 50 };
  const actual = await sharp(join(root, 'assets/.cache/og-images/example/og.png'))
    .extract(pathArea).removeAlpha().raw().toBuffer();
  const expected = await sharp(Buffer.from(`<svg width="1200" height="630" xmlns="http://www.w3.org/2000/svg"><rect width="1200" height="630" fill="#3b4252"/><text x="60" y="580" font-family="Cascadia Code" font-size="18px" fill="#ebcb8b">&gt; bred.sccl.cc/example/</text></svg>`))
    .extract(pathArea).removeAlpha().raw().toBuffer();
  assert.ok(actual.equals(expected), 'path renders yellow with the > prefix and space');
}));

test('description moves down with wrapped titles without overlapping title or footer', async () => fixture(async root => {
  const pages = [
    { ...example, link: '/short/', title: 'Short' },
    { ...example, link: '/long/', title: 'Очень длинный русский заголовок про безопасность и ' + 'длинноесловобезпробелов'.repeat(8) },
  ].map(page => ({ ...page, description: 'Подробное описание статьи на русском языке. '.repeat(20) }));
  await generateOG({ config, model: { pages } });
  const short = await image(root, pages[0]);
  const long = await image(root, pages[1]);
  assert.ok(short.ink(60, 215, 1140, 250) > 0, 'short title description starts early');
  assert.equal(long.ink(60, 325, 1140, 340), 0, 'clear title-description gap for three-line title');
  assert.ok(long.ink(60, 345, 1140, 515) > 0, 'long title still leaves description space');
  for (const result of [short, long]) {
    assert.equal(result.ink(1140, 100, 1200, 545), 0, 'right margin');
    assert.equal(result.ink(0, 525, 1200, 545), 0, 'footer gap');
  }
}));

test('long paths are truncated before the date and all footer text stays inside margins', async () => fixture(async root => {
  const page = { ...example, link: '/ru/posts/' + 'очень-длинный-путь/'.repeat(8) };
  await generateOG({ config, model: { pages: [page] } });
  const { ink } = await image(root, page);
  assert.ok(ink(700, 550, 850, 600) > 0, 'long path extends across footer');
  assert.equal(ink(990, 550, 1010, 600), 0, 'gap between path and date');
  assert.equal(ink(1141, 550, 1200, 630), 0, 'footer right margin');
}));

test('local hand-drawn backgrounds are resized and composited behind text', async () => fixture(async root => {
  mkdirSync(join(root, 'assets/pictures'), { recursive: true });
  await sharp({ create: { width: 240, height: 126, channels: 3, background: '#123456' } })
    .png().toFile(join(root, 'assets/pictures/og background.png'));
  await generateOG({ config: { ...config, og: { ...config.og, background_image: 'assets/pictures/og background.png' } }, model: { pages: [example] } });
  const { pixel } = await image(root);
  assert.deepEqual(pixel(0, 0), [18, 52, 86]);
  assert.deepEqual(pixel(1199, 629), [18, 52, 86]);
}));

test('disabled description and date leave their regions empty', async () => fixture(async root => {
  await generateOG({ config: { ...config, og: { ...config.og, show_desc: false, show_date: false } }, model: { pages: [example] } });
  const { ink } = await image(root);
  assert.equal(ink(60, 215, 1140, 515), 0);
  assert.equal(ink(950, 550, 1140, 600), 0);
}));
