// A row of rounded glass fins. Project each face from the same oblique
// angle, rotating the cross section along a gently rising wave.
function drawWave(ctx, tilt) {
  const {PI, sin, cos} = Math;
  const gradient = (x, y, u, v, stops) => {
    const g = ctx.createLinearGradient(x, y, u, v);
    for(const [pos, color] of stops) g.addColorStop(pos, color);
    return g;
  };
  ctx.setTransform(2.5, 0, 0, 2.5, 0, 0);
  ctx.clearRect(0, 0, 640, 310);
  const count = 38;
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const p = t * PI;
    const scale = .68 + .28 * sin(p);
    const x = 66 + t * 508;
    const y = 154 + 46 * sin(p * 2.2 - .8);
    const angle = p * 1.48 - .79 + tilt * .19 * sin(p);
    const b = cos(angle), c = sin(angle);
    const w = 110 * scale, h = 168 * scale;
    const rect = new Path2D();
    rect.roundRect(-w/2, -h/2, w, h, 14);
    const face = new Path2D();
    face.addPath(rect, new DOMMatrix([.58*b, .27*b+c, -.58*c, b-.27*c, x, y]));

    // The rim catches a separate, narrow stripe of reflected light.
    const hue = 197 + 51*t - 4*sin(p*2.1 - 2);
    const tone = (l, a) => `hsla(${hue},94%,${l}%,${a})`;
    const glint = 41*sin(angle+.35);
    ctx.globalAlpha = .57 + .43*sin(p);
    ctx.fillStyle = gradient(x-glint, y-86, x+glint, y+86, [
      [0,tone(76,.25)], [.05,'#ffffffb0'], [.27,tone(74,.10)], [.50,tone(61,.08)],
      [.67,tone(65,.27)], [.86,tone(84,.39)], [1,tone(73,.10)]
    ]);
    ctx.fill(face);
    ctx.lineWidth = 2;
    ctx.strokeStyle = gradient(x-20, y-93, x+20, y+93, [
      [0,tone(58,.54)], [.19,tone(75,.89)], [.38,'#fff'], [.48,tone(69,.86)],
      [.76,tone(52,.72)], [.91,tone(71,.7)], [1,tone(62,.6)]
    ]);
    ctx.stroke(face);
    ctx.save();
    ctx.translate(1.6,0);
    ctx.lineWidth = 1.05;
    ctx.strokeStyle = '#ffffffec';
    ctx.stroke(face);
    ctx.restore();
  }
}

function mountWave(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx || !window.Path2D || !Path2D.prototype.roundRect || !Path2D.prototype.addPath) return;
  const motion = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  let target = 0, tilt = 0, frame = 0;
  function paint() {
    frame = 0;
    if (!canvas.offsetWidth || !motion.matches) target = tilt = 0;
    if (Math.abs(target - tilt) > .008) {
      tilt += (target - tilt) * .16;
      frame = requestAnimationFrame(paint);
    } else {
      tilt = target;
    }
    drawWave(ctx, tilt);
  }
  function move(value) {
    target = value;
    if (!frame) frame = requestAnimationFrame(paint);
  }
  canvas.addEventListener('pointermove', e => {
    if (motion.matches) move(e.offsetX / canvas.clientWidth * 2 - 1);
  });
  canvas.addEventListener('pointerleave', () => move(0));
  motion.addEventListener('change', () => move(0));
  paint();
}

mountWave(document.querySelector('.wave'));
