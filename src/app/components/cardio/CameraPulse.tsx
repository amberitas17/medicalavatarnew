import { useEffect, useRef, useState } from 'react';
import { estimatePulse, fingertip, type PulseSample } from '../../../services/cameraPulse';
import { restingPulseAlert } from '../../../services/cardioIntelligence';

const button = {
  padding: '12px 14px', borderRadius: 12, background: '#24599b',
  cursor: 'pointer', color: 'white', fontWeight: 700,
};
const retry = 'No reliable estimate. Try again in good light or use the manual check.';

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
  const [seconds, setSeconds] = useState(0);
  const [result, setResult] = useState<number | null>(null);
  const alert = result && restingPulseAlert(result, age);

  useEffect(() => {
    if (!active || !video.current) return;
    const player = video.current;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let stream: MediaStream | undefined;
    let stopped = false;
    let interval = 0;
    let previous = -1;
    const samples: PulseSample[] = [];
    const timeout = window.setTimeout(() => finish(retry), 60000);

    function stop() {
      stopped = true;
      window.clearTimeout(timeout);
      window.clearInterval(interval);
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
    function hide() {
      if (document.hidden) finish('Check interrupted. Keep this screen open and try again.');
    }
    function sample() {
      if (stopped || !ctx || player.readyState < 2 || player.currentTime === previous) return;
      previous = player.currentTime;
      try {
        ctx.drawImage(player, 0, 0, 32, 32);
        const frame = fingertip(ctx.getImageData(0, 0, 32, 32).data, performance.now() / 1000);
        if (!frame || (samples.length && frame.t - samples[samples.length - 1].t > 0.25)) {
          samples.length = 0;
          setSeconds(0);
          setStatus('Cover the rear lens lightly with your fingertip. Keep still in good light.');
          return;
        }
        samples.push(frame);
        const elapsed = frame.t - samples[0].t;
        setStatus(elapsed < 2 ? 'Hold still while the camera adjusts…' : 'Keep your finger still.');
        setSeconds(Math.max(0, Math.floor(elapsed - 2)));
        if (elapsed >= 32) {
          const bpm = estimatePulse(samples.filter(s => s.t >= samples[0].t + 2));
          finish(bpm ? 'Camera estimate' : retry, bpm);
        }
      } catch {
        finish(retry);
      }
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
        if ((track.getCapabilities?.() as { torch?: boolean })?.torch) {
          await track.applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] }).catch(() => {});
        }
        if (stopped) return;
        setStatus('Lightly cover the rear camera lens with your fingertip.');
        interval = window.setInterval(sample, 33);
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
    <video ref={video} muted playsInline aria-hidden="true" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} />
    <p role="status">{status} {result && <strong>· {result} bpm</strong>}</p>
    {active && <>
      <progress style={{ width: '100%' }} max={30} value={seconds} aria-label="Camera check progress" />
      <p>{seconds} / 30 seconds · Stop if the light feels hot.</p>
    </>}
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
