// The interface remains usable without the optical effects.
const art = document.querySelector('.sculpture');
const image = art.querySelector('img');
const lens = document.querySelector('#lens');
const ctx = lens.getContext('2d');
const meta = document.querySelector('meta[name="theme-color"]');
const color = () => { meta.content=document.documentElement.classList.contains('dark')?'#062a2a':'#e1efeb'; };
new MutationObserver(color).observe(document.documentElement,{attributeFilter:['class']});
color();
const browse = document.querySelector('#browse');
const providers = document.querySelector('#vendors');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const pointer = matchMedia('(hover: hover) and (pointer: fine)');
const enabled = () => pointer.matches && !reduce.matches && !document.hidden;

browse.addEventListener('click', () => {
  document.querySelector('.browser').scrollIntoView({behavior:reduce.matches ? 'instant' : 'smooth'});
  document.querySelector('#find').focus({preventScroll:true});
});
browse.addEventListener('pointermove', e => {
  if (!enabled()) return;
  const box = browse.getBoundingClientRect();
  const x = (e.clientX-box.left)/box.width-.5;
  const y = (e.clientY-box.top)/box.height-.5;
  browse.style.translate = (x*7)+'px '+(y*6)+'px';
});
browse.addEventListener('pointerleave', () => browse.style.removeProperty('translate'));
providers.addEventListener('pointermove', e => {
  if (!enabled()) return;
  const card = e.target.closest('.vendor');
  if (!card) return;
  const box = card.getBoundingClientRect();
  card.style.setProperty('--x', (e.clientX-box.left)+'px');
  card.style.setProperty('--y', (e.clientY-box.top)+'px');
});

// Successive concentric clips let the rim refract much more than the centre.
// Each draw samples a small area of the decoded WebP. No full-screen buffer.
const size = lens.width, half = size / 2;
function refract(x, y, width, height, radius) {
  const sx = image.naturalWidth / width;
  const sy = image.naturalHeight / height;
  ctx.clearRect(0,0,size,size);
  for (let i=0; i<15; i++) {
    const r = 1 - (i/15)**1.9;
    const mag = 1.23 - .48 * r**8;
    const span = radius/mag;
    ctx.save();
    ctx.beginPath();
    ctx.arc(half,half,r*half,0,2*Math.PI);
    ctx.clip();
    ctx.clearRect(0,0,size,size);
    ctx.drawImage(image,(x-span)*sx,(y-span)*sy,2*span*sx,2*span*sy,0,0,size,size);
    ctx.restore();
  }
  const gleam = ctx.createLinearGradient(0,0,half,size);
  gleam.addColorStop(0,'#ffffff93');
  gleam.addColorStop(.41,'#ffffff02');
  gleam.addColorStop(.83,'#c5ffea04');
  gleam.addColorStop(1,'#fbc9a851');
  ctx.fillStyle = gleam;
  ctx.fillRect(0,0,size,size);
}
let x=0, y=0, tx=0, ty=0, vx=0, vy=0, frame=0, active=false;
function leave() {
  active = false;
  cancelAnimationFrame(frame);
  frame=0;
  lens.classList.remove('visible');
}
function animate() {
  frame = 0;
  if (!active || !enabled() || !art.offsetWidth) return leave();
  const w = art.clientWidth, h = art.clientHeight, r = lens.offsetWidth / 2;
  vx = (vx + .16 * (tx-x)) * .6;
  vy = (vy + .16 * (ty-y)) * .6;
  x+=vx;
  y+=vy;
  lens.style.transform = 'translate3d('+(x-r)+'px,'+(y-r)+'px,0)';
  refract(x,y,w,h,r);
  lens.classList.add('visible');
  if (Math.hypot(x-tx,y-ty,vx,vy)>.08) frame=requestAnimationFrame(animate);
}
art.addEventListener('pointermove', e => {
  if (!enabled() || !ctx || !image.naturalWidth || e.pointerType==='touch') return;
  const box = art.getBoundingClientRect();
  tx = e.clientX - box.left;
  ty = e.clientY - box.top;
  if (!active) {
    x=tx; y=ty; vx=vy=0;
    active=true;
  }
  if (!frame) frame=requestAnimationFrame(animate);
});
art.addEventListener('pointerleave',leave);
art.addEventListener('pointercancel',leave);
for (const event of ['blur','resize','hashchange','scroll']) window.addEventListener(event,leave,{passive:true});
document.addEventListener('visibilitychange',leave);
reduce.addEventListener('change',leave);
pointer.addEventListener('change',leave);
