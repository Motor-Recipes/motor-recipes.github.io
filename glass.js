// The highlight belongs to the hovered card, never to its text or icons.
const directory = document.getElementById('vendors');
const highlight = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
let frame = 0;
directory.addEventListener('pointermove', event => {
  if (!highlight.matches || event.pointerType === 'touch') return;
  const card = event.target.closest('.vendor');
  if (!card) return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    const bounds = card.getBoundingClientRect();
    card.style.setProperty('--px', Math.round(event.clientX - bounds.x) + 'px');
    card.style.setProperty('--py', Math.round(event.clientY - bounds.y) + 'px');
  });
}, {passive:true});
