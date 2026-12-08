import { createCanvas } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const size = 512;
const canvas = createCanvas(size, size);
const c = canvas.getContext('2d');
const round = (x, y, w, h, r) => { c.beginPath(); c.roundRect(x, y, w, h, r); };
round(0, 0, size, size, 112); c.fillStyle = '#17171a'; c.fill();
// A page with a folded corner.
c.beginPath();
c.moveTo(156, 108); c.lineTo(300, 108); c.lineTo(368, 176); c.lineTo(368, 388);
c.quadraticCurveTo(368, 404, 352, 404); c.lineTo(160, 404); c.quadraticCurveTo(144, 404, 144, 388);
c.lineTo(144, 120); c.quadraticCurveTo(144, 108, 156, 108); c.closePath();
c.fillStyle = '#ececec'; c.fill();
c.beginPath(); c.moveTo(300, 108); c.lineTo(300, 164); c.quadraticCurveTo(300, 176, 312, 176); c.lineTo(368, 176); c.closePath();
c.fillStyle = '#b9b9bd'; c.fill();
// Three lines that narrow: the document, distilled.
c.fillStyle = '#17171a';
for (const [y, w] of [[224, 168], [272, 124], [320, 80]]) { round(184, y, w, 18, 9); c.fill(); }
// The mark that something was checked.
c.beginPath(); c.arc(336, 340, 22, 0, Math.PI * 2); c.fillStyle = '#d9b25f'; c.fill();
writeFileSync(process.argv[2], canvas.toBuffer('image/png'));
