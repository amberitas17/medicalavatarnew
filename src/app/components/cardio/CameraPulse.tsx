import { useEffect, useRef, useState } from 'react';
import { analyzePulse, inspectFrame, pulseFeedback, type PulseFeedback, type PulseSample } from '../../../services/cameraPulse';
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
  const [lens, setLens] = useState('');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [feedback, setFeedback] = useState<PulseFeedback | null>(null);
  const [calibrated, setCalibrated] = useState(false);
  const [fps, setFps] = useState(0);
  const [light, setLight] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [result, setResult] = useState<number | null>(null);
  const alert = result && restingPulseAlert(result, age);

  useEffect(() => {
    if (!active || !video.current) return;
    const player = video.current;
    setLight('');
    setStatus('Starting camera…');
    setFps(0);
    let measuringFrom: number | null = null;
    let lastUpdate = -Infinity;
    function resetSignal() {
      samples.length = 0;
      measuringFrom = null;
      lastUpdate = -Infinity;
      setFeedback(null);
      setSeconds(0);
      setCalibrated(false);
    }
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
    resetSignal();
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
            resetSignal();
          }
        } else blankSince = null;
        const frame = inspection.sample;
        const last = samples[samples.length - 1];
        if (last && (t < last.t || t - last.t > 0.25)) {
          resetSignal();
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
        if (t - lastUpdate >= 0.2) {
          lastUpdate = t;
          const info = pulseFeedback(samples);
          setFeedback(info);
          if (measuringFrom === null) {
            lastProblem = 'Calibration timed out. Try a different lens or count manually.';
            setStatus('Calibrating… ' + info.hint);
            if (info.quality === 'Good') {
              measuringFrom = t;
              setCalibrated(true);
            }
          }
          if (measuringFrom !== null) {
            lastProblem = 'Capture timed out. Keep the lens covered or count manually.';
            setStatus('Measuring. ' + info.hint);
          }
        }
        if (measuringFrom === null) return;
        const elapsed = t - measuringFrom;
        setSeconds(Math.min(30, Math.floor(elapsed)));
        if (elapsed >= 30) {
          const start = measuringFrom;
          const analysis = analyzePulse(samples.filter(s => s.t >= start));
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
          audio: false, video: {
            ...(lens ? { deviceId: { exact: lens } } : { facingMode: { exact: 'environment' } }),
            width: { ideal: 320 }, frameRate: { ideal: 30 } },
        });
        if (stopped) {
          media.getTracks().forEach(track => track.stop());
          return;
        }
        stream = media;
        const track = media.getVideoTracks()[0];
        // Labels and persistent IDs may only become available after permission.
        if (track.getSettings().facingMode === 'user') {
          finish('This lens faces forward. Select a rear camera or use the manual check.');
          return;
        }
        navigator.mediaDevices.enumerateDevices?.().then(devices => {
          if (!stopped) setCameras(devices.filter(d => d.kind === 'videoinput' && d.deviceId &&
            !/front|selfie|facetime/i.test(d.label)));
        }).catch(() => { /* The default rear camera still works. */ });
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
            resetSignal();
            previous = -1;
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
  }, [active, lens]);

  const quality = feedback?.quality ?? 'Poor';
  const color = { Poor: '#fca5a5', Fair: '#fcd34d', Good: '#5eead4' }[quality];

  return <>
    {active && <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 10 }}>
      <video ref={video} muted playsInline aria-label="Live rear camera preview"
        style={{ width: 76, height: 76, objectFit: 'cover', borderRadius: '50%', background: '#050c20' }} />
      <div style={{ flex: 1 }}>Lens preview<br /><small>{light}</small><br /><small>{fps ? `${fps} frames/s` : 'Checking video…'}</small></div>
    </div>}
    {cameras.length > 1 && !result && <label style={{ display: 'block', marginBottom: 12 }}>
      Rear camera
      <select value={lens} onChange={e => setLens(e.target.value)}
        style={{ width: '100%', background: '#102141', color: 'white', padding: 10, borderRadius: 10 }}>
        <option value="">Automatic</option>
        {cameras.map((device, i) => <option key={device.deviceId} value={device.deviceId}>
          {device.label || `Camera ${i + 1}`}
        </option>)}
      </select>
    </label>}
    {active && <div style={{ padding: 12, borderRadius: 12, background: '#060f23', marginBottom: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <strong style={{ color }}>Signal · {quality}</strong>
        <small>{feedback?.channel ? `${feedback.channel} channel` : 'Waiting for signal'}</small>
      </div>
      <svg viewBox="0 0 300 72" width="100%" role="img" aria-label="Live optical signal from the camera">
        <path d="M0 36H300" stroke="#253654" strokeDasharray="3 5" />
        {feedback?.points && <polyline points={feedback.points} fill="none" stroke={color} strokeWidth="2" />}
      </svg>
      <small>Optical waveform · {calibrated ? 'Recording pulse' : 'Waiting for a steady signal'}</small>
    </div>}
    <p role="status">{status} {result && <strong>· {result} bpm</strong>}</p>
    {active && <>
      {calibrated && <progress style={{ width: '100%' }} max={30} value={seconds} aria-label="Camera check progress" />}
      <p>{calibrated ? `${seconds} / 30 seconds` : 'Timer starts at Good'} · Stop if the light feels hot.</p>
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
