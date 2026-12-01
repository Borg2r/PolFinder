// Skjermtastaturet på iPhone legger seg oppå siden uten å si fra til CSS: et ark som
// står nederst blir liggende bak det. Nettleseren forteller likevel hvor stor den
// synlige delen er, så vi regner ut hvor mye tastaturet dekker og gir det til CSS
// som --keyboard. (Android krymper siden selv, se viewport-linja i index.html.)

export function watchKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  let frame = 0;
  const update = () => {
    frame = 0;
    const covered = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
    // Små avvik er adressefeltet som kommer og går, ikke et tastatur.
    document.documentElement.style.setProperty('--keyboard', covered > 80 ? `${covered}px` : '0px');
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  update();
}
