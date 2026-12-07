import { useEffect, useRef } from "react";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

export default function GravityField() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d", { alpha: true });
    const media = window.matchMedia(REDUCED_MOTION);
    const pointer = { x: -1000, y: -1000, active: false, pulse: 0 };
    let particles = [];
    let width = 0;
    let height = 0;
    let ratio = 1;
    let frame = 0;
    let last = performance.now();
    let running = !document.hidden;

    function seedParticles() {
      const count = Math.min(108, Math.max(54, Math.floor(width / 15)));
      particles = Array.from({ length: count }, (_, index) => {
        const depth = 0.25 + Math.random() * 0.75;
        return {
          x: Math.random() * width,
          y: Math.random() * height,
          originX: Math.random() * width,
          originY: Math.random() * height,
          vx: 0,
          vy: 0,
          radius: 0.65 + depth * 1.35,
          alpha: 0.14 + depth * 0.36,
          depth,
          phase: Math.random() * Math.PI * 2,
          drift: 0.25 + Math.random() * 0.55,
          blue: index % 4 === 0,
        };
      });
    }

    function resize() {
      width = window.innerWidth;
      height = window.innerHeight;
      ratio = Math.min(window.devicePixelRatio || 1, 1.6);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      seedParticles();
      if (media.matches) draw(performance.now(), true);
    }

    function draw(time, still = false) {
      context.clearRect(0, 0, width, height);
      const delta = Math.min(32, time - last) / 16.67;
      last = time;
      pointer.pulse *= 0.94;

      for (let index = 0; index < particles.length; index += 1) {
        const particle = particles[index];
        if (!still) {
          particle.phase += 0.0035 * particle.drift * delta;
          particle.vx += Math.cos(particle.phase) * 0.0026 * particle.depth * delta;
          particle.vy += Math.sin(particle.phase * 0.82) * 0.0022 * particle.depth * delta;

          if (pointer.active) {
            const dx = pointer.x - particle.x;
            const dy = pointer.y - particle.y;
            const distance = Math.max(1, Math.hypot(dx, dy));
            const radius = 260;
            if (distance < radius) {
              const strength = Math.pow(1 - distance / radius, 2);
              const polarity = pointer.pulse > 0.16 ? -1 : 1;
              particle.vx += (dx / distance) * strength * 0.085 * polarity * delta;
              particle.vy += (dy / distance) * strength * 0.085 * polarity * delta;
            }
          }

          particle.vx += (particle.originX - particle.x) * 0.000018 * delta;
          particle.vy += (particle.originY - particle.y) * 0.000018 * delta;
          particle.vx *= 0.987;
          particle.vy *= 0.987;
          particle.x += particle.vx * delta;
          particle.y += particle.vy * delta;

          if (particle.x < -24) particle.x = width + 24;
          if (particle.x > width + 24) particle.x = -24;
          if (particle.y < -24) particle.y = height + 24;
          if (particle.y > height + 24) particle.y = -24;
        }

        const glow = context.createRadialGradient(
          particle.x,
          particle.y,
          0,
          particle.x,
          particle.y,
          particle.radius * 5.5,
        );
        const color = particle.blue ? "105, 154, 255" : "210, 218, 255";
        glow.addColorStop(0, "rgba(" + color + ", " + particle.alpha + ")");
        glow.addColorStop(0.35, "rgba(" + color + ", " + particle.alpha * 0.34 + ")");
        glow.addColorStop(1, "rgba(" + color + ", 0)");
        context.fillStyle = glow;
        context.beginPath();
        context.arc(particle.x, particle.y, particle.radius * 5.5, 0, Math.PI * 2);
        context.fill();

        if (index % 2 !== 0) continue;
        for (let otherIndex = index + 1; otherIndex < particles.length; otherIndex += 3) {
          const other = particles[otherIndex];
          const dx = other.x - particle.x;
          const dy = other.y - particle.y;
          const distance = Math.hypot(dx, dy);
          if (distance > 118) continue;
          context.strokeStyle = "rgba(151, 171, 235, " + (1 - distance / 118) * 0.075 + ")";
          context.lineWidth = 0.55;
          context.beginPath();
          context.moveTo(particle.x, particle.y);
          context.lineTo(other.x, other.y);
          context.stroke();
        }
      }
    }

    function loop(time) {
      if (!running || media.matches) return;
      draw(time);
      frame = window.requestAnimationFrame(loop);
    }

    function start() {
      window.cancelAnimationFrame(frame);
      last = performance.now();
      if (running && !media.matches) frame = window.requestAnimationFrame(loop);
      else draw(last, true);
    }

    function onPointerMove(event) {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.active = true;
    }

    function onPointerLeave() {
      pointer.active = false;
    }

    function onPointerDown(event) {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.active = true;
      pointer.pulse = 1;
    }

    function onVisibilityChange() {
      running = !document.hidden;
      start();
    }

    function onMotionChange() {
      start();
    }

    resize();
    start();
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave);
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    media.addEventListener("change", onMotionChange);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      media.removeEventListener("change", onMotionChange);
    };
  }, []);

  return <canvas ref={canvasRef} className="gravity-field" aria-hidden="true" />;
}
