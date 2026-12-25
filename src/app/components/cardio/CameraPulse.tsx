import { useEffect, useRef, useState } from 'react';
import { analyzePulse, inspectFrame, type PulseSample } from '../../../services/cameraPulse';
import { restingPulseAlert } from '../../../services/cardioIntelligence';

const button = {
  padding: '12px 14px', borderRadius: 12, background: '#24599b',
  cursor: 'pointer', color: 'white', fontWeight: 700,
};
const position = 'Cover the active rear lens until the preview turns red. If you see the room, try another lens.';

interface Props {
  age: number;
  saving: boolean;
  onSave: (bpm: number) => Promise<boolean>;
  close: () => void;
}

export function CameraPulse({ age, saving, onSave, close }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [active, setActive] = useState(true);
  const [status, setStatus] = useState('Allow rear camera access to begin.');
  const [fps, setFps] = useState(0);
  const [light, setLight] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [result, setResult] = useState<number | null>(null);
  const alert = result && restingPulseAlert(result, age);

  useEffect(() => {
    if (!active || !video.current) return;
    const player = video.current;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const backup = document.createElement('canvas');
    let useNative = false;
    let blankSince: number | null = null;
    let lastFrameAt = performance.now();
    let fpsStart = lastFrameAt;
    let frameCount = 0;
    let polling = false;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let stream: MediaStream | undefined;
    let stopped = false;
    let interval = 0;
    let previous = -1;
    const samples: PulseSample[] = [];
    let frameId = 0;
    let lastProblem = 'Camera did not deliver frames. Reopen this page in Safari or Chrome.';
    let timeout = window.setTimeout(() => finish('Camera did not start. Check camera permissions and retry.'), 30000);

    function stop() {
      stopped = true;
      window.clearTimeout(timeout);
      window.clearInterval(interval);
      if (frameId) player.cancelVideoFrameCallback?.(frameId);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', hide);
      stream?.getTracks().forEach(track => track.stop());
      player.srcObject = null;
    }
    function finish(message: string, bpm: number | null = null) {
      if (stopped) return;
      stop();
      setActive(false);
      setResult(bpm);
      setStatus(message);
    }
    function hide(event: Event) {
      if (document.hidden || event.type === 'pagehide') finish('Check interrupted. Keep this screen open and try again.');
    }
    function sample(t: number) {
      if (stopped || !ctx || player.readyState < 2 || !player.videoWidth ||
          !player.videoHeight || !Number.isFinite(t) || previous === t) return;
      lastFrameAt = performance.now();
      frameCount++;
      if (lastFrameAt - fpsStart >= 1000) {
        setFps(Math.round(1000 * frameCount / (lastFrameAt - fpsStart)));
        frameCount = 0;
        fpsStart = lastFrameAt;
      }
      previous = t;
      try {
        // Copy the whole video first. Cropping during drawImage can leave
        // the analysis buffer empty even while the live preview is visible.
        let pixels: Uint8ClampedArray;
        if (useNative) {
          const w = player.videoWidth, h = player.videoHeight;
          if (backup.width !== w) backup.width = w;
          if (backup.height !== h) backup.height = h;
          const native = backup.getContext('2d');
          if (!native) return finish('Camera data unavailable. Use the manual check.');
          native.drawImage(player, 0, 0);
          const side = Math.min(96, Math.floor(Math.min(w, h) / 2));
          pixels = native.getImageData((w - side) / 2, (h - side) / 2, side, side).data;
        } else {
          ctx.drawImage(player, 0, 0, 64, 64);
          pixels = ctx.getImageData(16, 16, 32, 32).data;
        }
        const inspection = inspectFrame(pixels, t);
        if (inspection.kind === 'blank') {
          blankSince ??= lastFrameAt;
          if (!useNative && lastFrameAt - blankSince >= 500) {
            useNative = true;
            samples.length = 0;
            setSeconds(0);
          }
        } else blankSince = null;
        const frame = inspection.sample;
        const last = samples[samples.length - 1];
        if (last && (t < last.t || t - last.t > 0.25)) {
          samples.length = 0;
          setSeconds(0);
          lastProblem = 'Capture was interrupted. Keep the lens covered and this screen open.';
          setStatus(lastProblem);
        }
        if (!frame) {
          // Drop isolated unusable frames. A sustained gap still resets the check.
          if (!samples.length) {
            lastProblem = inspection.kind === 'blank'
              ? 'No image data detected. If the preview is red, restart the camera check or use the manual check.'
              : inspection.kind === 'dim' ? 'Low light across the lens. Try lighter pressure.' : position;
            setStatus(lastProblem);
          }
          return;
        }
        samples.push(frame);
        const elapsed = t - samples[0].t;
        lastProblem = 'Could not collect 30 continuous seconds. Keep the preview red and hold still.';
        setStatus(elapsed < 2 ? 'Lens covered. Adjusting exposure…' : 'Lens covered. Keep still.');
        setSeconds(Math.max(0, Math.floor(elapsed - 2)));
        if (elapsed >= 32) {
          const analysis = analyzePulse(samples.filter(s => s.t >= samples[0].t + 2));
          if ('error' in analysis) finish(analysis.error);
          else finish('Camera estimate', analysis.bpm);
        }
      } catch {
        finish('Unable to read camera frames. Reopen the link in your phone browser or count manually.');
      }
    }
    function nextFrame() {
      frameId = player.requestVideoFrameCallback((_, metadata) => {
        if (polling || stopped) return;
        sample(metadata.mediaTime);
        if (!stopped) nextFrame();
      });
    }
    async function start() {
      if (!navigator.mediaDevices?.getUserMedia || !ctx) {
        finish('Camera unavailable. Open the HTTPS link in your phone browser or use the manual check.');
        return;
      }
      try {
        const media = await navigator.mediaDevices.getUserMedia({
          audio: false, video: { facingMode: { exact: 'environment' }, width: { ideal: 320 }, frameRate: { ideal: 30 } },
        });
        if (stopped) {
          media.getTracks().forEach(track => track.stop());
          return;
        }
        stream = media;
        const track = media.getVideoTracks()[0];
        track.onended = () => finish('Camera disconnected. Try again or use the manual check.');
        player.srcObject = media;
        await player.play();
        if (stopped) return;
        // Some browsers omit torch from capabilities even when constraints work.
        try {
          await track.applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] });
        } catch { /* Ambient light can still work. */ }
        if (stopped) return;
        const torch = (track.getSettings() as MediaTrackSettings & { torch?: boolean }).torch;
        setLight(torch ? 'Flashlight on' : 'If the light is off, use bright ambient light');
        setStatus(position);
        window.clearTimeout(timeout);
        timeout = window.setTimeout(() => finish(lastProblem), 60000);
        lastFrameAt = fpsStart = performance.now();
        polling = typeof player.requestVideoFrameCallback !== 'function';
        if (!polling) nextFrame();
        interval = window.setInterval(() => {
          const stalled = performance.now() - lastFrameAt;
          if (!polling && stalled > 1000) {
            // Some live streams stop advancing mediaTime after torch activation.
            polling = true;
            samples.length = 0;
            previous = -1;
            setSeconds(0);
          }
          if (polling) sample(player.currentTime);
          if (performance.now() - lastFrameAt > 3000) {
            finish('Camera frames stopped. Restart the camera check or use the manual check.');
          }
        }, 33);
      } catch (error) {
        finish(error instanceof DOMException && error.name === 'NotAllowedError'
          ? 'Camera access denied. Allow access in browser settings or use the manual check.'
          : 'Rear camera unavailable. Close other camera apps or use the manual check.');
      }
    }
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', hide);
    start();
    return stop;
  }, [active]);

  return <>
    {active && <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 10 }}>
      <video ref={video} muted playsInline aria-label="Live rear camera preview"
        style={{ width: 76, height: 76, objectFit: 'cover', borderRadius: '50%', background: '#050c20' }} />
      <div style={{ flex: 1 }}>Lens preview<br /><small>{light}</small><br /><small>{fps ? `${fps} frames/s` : 'Checking video…'}</small></div>
    </div>}
    <p role="status">{status} {result && <strong>· {result} bpm</strong>}</p>
    {active && <>
      <progress style={{ width: '100%' }} max={30} value={seconds} aria-label="Camera check progress" />
      <p>{seconds} / 30 seconds · Stop if the light feels hot.</p>
    </>}
    {!active && !result && <button style={button} onClick={() => {
      setSeconds(0);
      setLight('');
      setFps(0);
      setStatus('Starting camera…');
      setActive(true);
    }}>Try camera again</button>}
    {result && <>
      <p>Experimental estimate. Verify with a manual pulse count before saving. This cannot diagnose a condition.</p>
      {alert && <p role="alert" style={{ color: '#fecaca' }}>{alert.title}. {alert.message}</p>}
      <button style={button} disabled={saving} onClick={async () => {
        if (await onSave(result)) close();
      }}>Save resting estimate</button>
    </>}
    <button style={{ ...button, background: 'transparent' }} disabled={saving} onClick={close}>
      {active ? 'Cancel camera check' : 'Back to pulse checks'}
    </button>
  </>;
}
